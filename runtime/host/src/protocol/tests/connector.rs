//! `connector.*` through the real router, against the fake MCP server over
//! HTTP, with secrets in memory.

use std::sync::atomic::Ordering;
use std::sync::Arc;

use axum::http::StatusCode;
use serde_json::{json, Value};

use super::{bearer_device, event_is, host, session_id_of, Host};
use crate::connectors::credentials::MemorySecrets;
use crate::connectors::egress::SystemResolver;
use crate::connectors::fake_mcp::{tool, Era, FakeMcp, HttpServer};
use crate::connectors::mcp::MCP_APP_MIME;
use crate::connectors::oauth::support::{rig, Rig};
use crate::connectors::oauth::CALLBACK_DEADLINE;
use crate::connectors::runtime::{CallSession, Connectors, McpFactory, NoCards, SERVICE_TIMEOUT};
use crate::db::test_helpers::seed_conversation;
use crate::models::agent::AgentType;

const KEY: &str = "k3y-9d1e";

/// A change to a `connector.create` body.
type Edit = fn(&mut Value);

async fn connected_host() -> (Host, Arc<MemorySecrets>) {
    connected_host_over(false).await
}

/// With `http_transport`, the Host also serves its sockets.
async fn connected_host_over(http_transport: bool) -> (Host, Arc<MemorySecrets>) {
    let h = host(http_transport).await;
    let secrets = Arc::new(MemorySecrets::default());
    let service = Connectors::new(
        h.state.db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        secrets.clone(),
    );
    assert!(h.state.connectors.set(Arc::new(service)).is_ok());
    (h, secrets)
}

fn create_body(url: &str) -> Value {
    json!({
        "name": "Fake",
        "url": url,
        "auth": { "kind": "bearer" },
        "network": "local",
        "label": "Work",
        "secret": KEY,
    })
}

/// `op` answered, with the key never in what came back.
async fn ok(h: &Host, op: &str, body: Value) -> Value {
    let value = h.ok(op, body).await;
    assert!(!value.to_string().contains(KEY), "{op} echoed the key");
    value
}

/// A session that may run every tool the connector lists now.
async fn allowed(h: &Host, id: &str) -> CallSession {
    let grant = ok(
        h,
        "connector.grant.set",
        json!({ "connector_id": id, "default_policy": "ask", "new_tools": "ask" }),
    )
    .await;
    ok(
        h,
        "connector.grant.allow_all",
        json!({ "grant_id": grant["grant"]["grant_id"] }),
    )
    .await;
    CallSession {
        session_id: "s1".into(),
        conversation_id: None,
        workspace_id: None,
        agent: "codex".into(),
        engine: false,
        cards: Arc::new(NoCards),
    }
}

async fn created(h: &Host, server: &HttpServer) -> String {
    let body = ok(h, "connector.create", create_body(&server.url())).await;
    body["connector"]["connector_id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn a_key_in_the_file_store_is_listed_as_file() {
    let fake = FakeMcp::new(Era::DualEra);
    let server = fake.serve_http().await;
    let (h, secrets) = connected_host().await;
    secrets
        .file
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let body = ok(&h, "connector.create", create_body(&server.url())).await;
    assert_eq!(body["connector"]["credentials"], "file");
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"][0]["credentials"], "file");
}

#[tokio::test]
async fn a_server_added_by_url_is_connected_listed_and_its_tools_shown() {
    // Legacy over HTTP reports no tool changes of its own, so the
    // validation below is what sees the new list.
    let fake = FakeMcp::new(Era::Legacy("2025-06-18"));
    let server = fake.serve_http().await;
    let (h, secrets) = connected_host().await;
    let body = ok(&h, "connector.create", create_body(&server.url())).await;
    assert_eq!(body["validation_error"], Value::Null);
    let connector = &body["connector"];
    assert_eq!(connector["name"], "Fake");
    assert_eq!(connector["label"], "Work");
    assert_eq!(connector["slug"], "fake_work");
    assert_eq!(connector["status"], "active");
    assert_eq!(connector["credentials"], "keychain");
    assert_eq!(connector["tool_count"], 1);
    assert_eq!(
        connector["endpoints"],
        json!([{ "origin": server.url().trim_end_matches("/mcp"), "credentials": true }])
    );
    assert!(connector["last_validated_at"].is_string());
    let uid = connector["connector_id"].as_str().unwrap();
    assert_eq!(secrets.names(), [format!("connector:{uid}:api_key")]);

    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"], json!([connector]));

    let tools = ok(&h, "connector.tools", json!({ "connector_id": uid })).await;
    assert_eq!(tools["tools"][0]["name"], "echo");
    assert_eq!(tools["tools"][0]["input_schema"]["type"], "object");

    fake.set_tools(vec![tool("search", "Searches")]);
    let body = ok(&h, "connector.validate", json!({ "connector_id": uid })).await;
    assert_eq!(
        body["changes"],
        json!({ "added": ["search"], "changed": [], "removed": ["echo"] })
    );
}

#[tokio::test]
async fn a_new_key_reconnects_the_same_connector() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let (h, secrets) = connected_host().await;
    let id = created(&h, &server).await;
    let new_key = "n3w-k3y-77";
    let body = ok(
        &h,
        "connector.set_secret",
        json!({ "connector_id": id, "secret": new_key }),
    )
    .await;
    assert!(!body.to_string().contains(new_key), "the new key came back");
    assert_eq!(body["validation_error"], Value::Null);
    assert_eq!(body["connector"]["connector_id"], id.as_str());
    assert_eq!(body["connector"]["status"], "active");
    assert_eq!(body["connector"]["label"], "Work");
    let last = fake.received().pop().unwrap();
    assert_eq!(
        last.header("authorization"),
        Some(format!("Bearer {new_key}").as_str())
    );
    assert_eq!(secrets.names().len(), 1);

    let (status, code) = h
        .err(
            "connector.set_secret",
            json!({ "connector_id": id, "secret": " " }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input")
    );
    ok(&h, "connector.revoke", json!({ "connector_id": id })).await;
    let (status, code) = h
        .err(
            "connector.set_secret",
            json!({ "connector_id": id, "secret": new_key }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "connector_unavailable")
    );
}

#[tokio::test]
async fn a_server_that_cannot_be_reached_is_kept_as_failed() {
    let (h, _) = connected_host().await;
    let body = ok(
        &h,
        "connector.create",
        create_body("http://127.0.0.1:9/mcp"),
    )
    .await;
    assert_eq!(body["connector"]["status"], "error");
    assert_eq!(body["validation_error"]["code"], "connection_failed");
    assert!(body["connector"]["error"].is_string());
    let uid = body["connector"]["connector_id"].as_str().unwrap();
    let (status, code) = h
        .err("connector.validate", json!({ "connector_id": uid }))
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_GATEWAY, "connection_failed")
    );
}

#[tokio::test]
async fn refused_creations_say_why_and_leave_nothing() {
    let (h, secrets) = connected_host().await;
    let url = "http://127.0.0.1:9/mcp";
    let edits: [(&str, Edit); 5] = [
        ("no key", |b| b["secret"] = Value::Null),
        ("key for an open server", |b| {
            b["auth"] = json!({ "kind": "none" })
        }),
        ("public plain http", |b| b["network"] = json!("public")),
        ("blank label", |b| b["label"] = json!(" ")),
        ("bad header", |b| {
            b["auth"] = json!({ "kind": "header", "header": "bad header" })
        }),
    ];
    for (what, edit) in edits {
        let mut body = create_body(url);
        edit(&mut body);
        let (status, code) = h.err("connector.create", body).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_input"),
            "{what}"
        );
    }
    let mut body = create_body(url);
    body["extra"] = json!(1);
    let (_, code) = h.err("connector.create", body).await;
    assert_eq!(code, "invalid_request");

    secrets.broken.store(true, Ordering::SeqCst);
    let (status, code) = h.err("connector.create", create_body(url)).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::SERVICE_UNAVAILABLE, "keychain_unavailable")
    );
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"], json!([]));
}

#[tokio::test]
async fn revoking_makes_the_connector_unusable_and_retries_a_locked_keychain() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let (h, secrets) = connected_host().await;
    let uid = created(&h, &server).await;
    let one = json!({ "connector_id": uid });

    secrets.broken.store(true, Ordering::SeqCst);
    let body = ok(&h, "connector.revoke", one.clone()).await;
    assert_eq!(body["connector"]["status"], "revoking");
    assert!(body["connector"]["error"].is_string());
    let (status, code) = h.err("connector.validate", one.clone()).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "connector_unavailable")
    );

    secrets.broken.store(false, Ordering::SeqCst);
    let body = ok(&h, "connector.revoke", one.clone()).await;
    assert_eq!(body["connector"]["status"], "revoked");
    assert_eq!(body["connector"]["error"], Value::Null);
    assert!(secrets.names().is_empty());
    // Revoking again is fine.
    ok(&h, "connector.revoke", one).await;
}

#[tokio::test]
async fn unknown_connectors_are_not_found() {
    let (h, _) = connected_host().await;
    for op in [
        "connector.validate",
        "connector.revoke",
        "connector.tools",
        "connector.executions",
    ] {
        let (status, code) = h.err(op, json!({ "connector_id": "nope" })).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::NOT_FOUND, "not_found"),
            "{op}"
        );
    }
}

#[tokio::test]
async fn a_paired_device_lists_and_revokes_but_adds_nothing() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let (h, _) = connected_host().await;
    let uid = created(&h, &server).await;
    let device = bearer_device(&h, "dev-1").await;

    let (status, body) = h
        .call_as(&device, "connector.create", create_body(&server.url()))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"]["code"], "permission_denied");
    let (status, body) = h
        .call_as(
            &device,
            "connector.set_secret",
            json!({ "connector_id": uid, "secret": "k" }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"]["code"], "permission_denied");

    let (status, body) = h.call_as(&device, "connector.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["connectors"].as_array().unwrap().len(), 1);
    let (status, body) = h
        .call_as(&device, "connector.revoke", json!({ "connector_id": uid }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["connector"]["status"], "revoked");
}

/// Runs grant op `op`, which makes every proxy list its tools again.
async fn changed(h: &Host, id: &str, op: &str, body: Value) -> Value {
    let connectors = h.state.connectors().await;
    let before = connectors.runtime(id).revision();
    let result = ok(h, op, body).await;
    assert!(connectors.runtime(id).revision() > before, "{op}");
    result
}

#[tokio::test]
async fn grants_say_which_sessions_may_use_a_connector_and_each_tool() {
    let fake = FakeMcp::new(Era::Legacy("2025-06-18"));
    let server = fake.serve_http().await;
    let (h, _) = connected_host().await;
    let id = created(&h, &server).await;
    let one = json!({ "connector_id": id });

    let body = changed(
        &h,
        &id,
        "connector.grant.set",
        json!({ "connector_id": id, "default_policy": "ask", "new_tools": "deny" }),
    )
    .await;
    let grant = &body["grant"];
    assert_eq!(grant["workspace_id"], Value::Null);
    assert_eq!(grant["agent"], Value::Null);
    assert_eq!(grant["default_policy"], "ask");
    assert_eq!(grant["new_tools"], "deny");
    let grant_id = grant["grant_id"].clone();

    let body = changed(
        &h,
        &id,
        "connector.tool_policy.set",
        json!({ "grant_id": grant_id, "tool": "echo", "policy": "allow" }),
    )
    .await;
    assert_eq!(
        body["grant"]["tools"],
        json!([{ "name": "echo", "policy": "allow", "changed": false }])
    );

    // The tool changes: its allow no longer holds, until given again.
    fake.set_tools(vec![tool("echo", "Echoes, now differently")]);
    ok(&h, "connector.validate", one.clone()).await;
    let list = ok(&h, "connector.grant.list", one.clone()).await;
    assert_eq!(list["grants"][0]["tools"][0]["changed"], true);
    let body = changed(
        &h,
        &id,
        "connector.grant.allow_all",
        json!({ "grant_id": grant_id }),
    )
    .await;
    assert_eq!(body["grant"]["tools"][0]["changed"], false);

    let scoped = changed(
        &h,
        &id,
        "connector.grant.set",
        json!({ "connector_id": id, "workspace_id": h.workspace_id,
                "agent": "codex", "default_policy": "deny", "new_tools": "deny" }),
    )
    .await;
    assert_eq!(scoped["grant"]["workspace_id"], h.workspace_id.as_str());
    assert_eq!(scoped["grant"]["agent"], "codex");
    let list = ok(&h, "connector.grant.list", one.clone()).await;
    assert_eq!(list["grants"].as_array().unwrap().len(), 2);

    changed(
        &h,
        &id,
        "connector.grant.remove",
        json!({ "grant_id": scoped["grant"]["grant_id"] }),
    )
    .await;
    let list = ok(&h, "connector.grant.list", one).await;
    assert_eq!(list["grants"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn grant_changes_that_cannot_hold_are_refused() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let (h, _) = connected_host().await;
    let id = created(&h, &server).await;
    let set = |extra: Value| {
        let mut body = json!({ "connector_id": id, "default_policy": "ask",
                               "new_tools": "ask" });
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        body
    };

    let (_, code) = h
        .err(
            "connector.grant.set",
            set(json!({ "default_policy": "allow" })),
        )
        .await;
    assert_eq!(code, "invalid_request", "a fallback never allows");
    let (status, code) = h
        .err(
            "connector.grant.set",
            set(json!({ "workspace_id": h.wt_workspace_id })),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input")
    );
    let (_, code) = h
        .err(
            "connector.grant.set",
            set(json!({ "workspace_id": "nope" })),
        )
        .await;
    assert_eq!(code, "not_found");
    let (_, code) = h
        .err(
            "connector.grant.set",
            set(json!({ "connector_id": "nope" })),
        )
        .await;
    assert_eq!(code, "not_found");

    let grant = ok(&h, "connector.grant.set", set(json!({}))).await;
    let grant_id = grant["grant"]["grant_id"].clone();
    let (_, code) = h
        .err(
            "connector.tool_policy.set",
            json!({ "grant_id": grant_id, "tool": "drop_db", "policy": "allow" }),
        )
        .await;
    assert_eq!(code, "not_found");
    ok(
        &h,
        "connector.grant.remove",
        json!({ "grant_id": grant_id }),
    )
    .await;
    let (_, code) = h
        .err("connector.grant.remove", json!({ "grant_id": grant_id }))
        .await;
    assert_eq!(code, "not_found");

    let device = bearer_device(&h, "dev-1").await;
    for (op, body) in [
        ("connector.grant.set", set(json!({}))),
        ("connector.grant.remove", json!({ "grant_id": 1 })),
        (
            "connector.tool_policy.set",
            json!({ "grant_id": 1, "tool": "echo", "policy": "allow" }),
        ),
        ("connector.grant.allow_all", json!({ "grant_id": 1 })),
    ] {
        let (status, body) = h.call_as(&device, op, body).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{op}: {body}");
    }
    let (status, _) = h
        .call_as(
            &device,
            "connector.grant.list",
            json!({ "connector_id": id }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "a paired device may look");
}

#[tokio::test]
async fn a_connectors_calls_are_listed_newest_first_without_their_arguments() {
    let fake = FakeMcp::new(Era::Legacy("2025-06-18"));
    let server = fake.serve_http().await;
    let (h, _) = connected_host().await;
    let id = created(&h, &server).await;
    let connectors = h.state.connectors().await;
    let session = allowed(&h, &id).await;
    let secret = json!({ "text": "ship the token sk-live-42" });
    let arguments = secret.as_object().unwrap().clone();
    for _ in 0..3 {
        assert!(
            !connectors
                .call(&session, &id, "echo", arguments.clone())
                .await
                .is_error
        );
    }
    assert!(
        connectors
            .call(&session, &id, "missing", arguments)
            .await
            .is_error
    );

    let device = bearer_device(&h, "dev-1").await;
    let (status, body) = h
        .call_as(
            &device,
            "connector.executions",
            json!({ "connector_id": id, "limit": 2 }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(!body.to_string().contains("sk-live-42"), "{body}");
    let first = body["executions"].as_array().unwrap();
    assert_eq!(first.len(), 2);
    let newest = &first[0];
    assert_eq!(newest["tool"], "missing");
    assert_eq!(newest["state"], "rejected");
    assert_eq!(newest["reason"], "not_exposed");
    assert_eq!(newest["dispatched_at"], Value::Null);
    assert!(newest["detail"]
        .as_str()
        .unwrap()
        .contains("nothing was sent"));
    let cursor = body["next_cursor"].clone();
    assert!(cursor.is_string());

    let body = ok(
        &h,
        "connector.executions",
        json!({ "connector_id": id, "cursor": cursor }),
    )
    .await;
    let rest = body["executions"].as_array().unwrap();
    assert_eq!(rest.len(), 2);
    assert_eq!(body["next_cursor"], Value::Null);
    let oldest = &rest[1];
    assert_eq!(oldest["state"], "succeeded");
    assert_eq!(oldest["arg_keys"], json!(["text"]));
    assert!(oldest["dispatched_at"].is_string());
    assert!(oldest["upstream_ms"].is_i64() && oldest["overhead_ms"].is_i64());
    assert_eq!(oldest["detail"], Value::Null);

    let (status, code) = h
        .err(
            "connector.executions",
            json!({ "connector_id": id, "cursor": "nope" }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input")
    );
}

#[tokio::test]
async fn each_call_is_published_as_it_starts_and_as_it_ends() {
    let fake = FakeMcp::new(Era::Legacy("2025-06-18"));
    let server = fake.serve_http().await;
    let (h, _) = connected_host_over(true).await;
    let id = created(&h, &server).await;
    let (mut feed, snapshot) = h.feed().await;
    assert!(
        !snapshot.to_string().contains("execution"),
        "not in the snapshot"
    );

    let connectors = h.state.connectors().await;
    let secret = json!({ "text": "ship the token sk-live-42" });
    let arguments = secret.as_object().unwrap().clone();
    let session = allowed(&h, &id).await;
    assert!(
        !connectors
            .call(&session, &id, "echo", arguments)
            .await
            .is_error
    );

    let started = h
        .host_event(
            &mut feed,
            "the call started",
            event_is("connector.execution", |p| {
                p["execution"]["state"] == "received"
            }),
        )
        .await;
    assert_eq!(started["event"]["payload"]["connector_id"], id.as_str());
    let execution_id = started["event"]["payload"]["execution"]["execution_id"].clone();
    let ended = h
        .host_event(
            &mut feed,
            "the call ended",
            event_is("connector.execution", |p| {
                p["execution"]["execution_id"] == execution_id
            }),
        )
        .await;
    assert_eq!(ended["event"]["payload"]["execution"]["state"], "succeeded");
    assert!(!ended.to_string().contains("sk-live-42"), "{ended}");
}

#[tokio::test]
async fn a_call_that_asks_is_answered_through_its_session() {
    use crate::acp::delegation::listener::ConnectorSessionLookup;

    let fake = FakeMcp::new(Era::Legacy("2025-06-18"));
    let server = fake.serve_http().await;
    let (h, _) = connected_host().await;
    let id = created(&h, &server).await;
    let (sid, _rx) = h.live_session().await;
    // Granted to the session's root workspace and agent; tools ask.
    ok(
        &h,
        "connector.grant.set",
        json!({
            "connector_id": id,
            "workspace_id": h.workspace_id,
            "agent": "claude_code",
            "default_policy": "ask",
            "new_tools": "ask",
        }),
    )
    .await;
    let session = crate::acp::connector_cards::ConnectorSessions::new(
        h.state.db.conn.clone(),
        h.state.connection_manager.clone_ref(),
    )
    .session(super::CONN, std::path::Path::new(&h.wt), false)
    .await
    .unwrap();
    assert_eq!(
        session.workspace_id.as_deref(),
        Some(h.workspace_id.as_str())
    );

    let connectors = h.state.connectors().await;
    let call = {
        let (connectors, id) = (connectors.clone(), id.clone());
        let arguments = json!({ "text": "hi" }).as_object().unwrap().clone();
        tokio::spawn(async move { connectors.call(&session, &id, "echo", arguments).await })
    };
    let request = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let state = h
                .state
                .connection_manager
                .get_state(super::CONN)
                .await
                .unwrap();
            let snapshot = state.read().await.to_snapshot();
            let request = crate::protocol::events::project_snapshot(&snapshot, None)
                ["pending_request"]
                .clone();
            if !request.is_null() {
                return request;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the card is shown");
    assert_eq!(request["kind"], "connector_approval");
    let request_id = request["request_id"].clone();
    let binding = request["binding_hash"].clone();
    let respond = |decision: &str, binding: Value| {
        json!({
            "session_id": sid,
            "request_id": request_id,
            "kind": "connector_approval",
            "answer": { "decision": decision, "binding_hash": binding },
        })
    };

    let device = bearer_device(&h, "dev-1").await;
    let (status, body) = h
        .call_as(
            &device,
            "session.respond",
            respond("always", binding.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"]["code"], "permission_denied");
    let (status, body) = h
        .call_as(
            &device,
            "session.respond",
            respond("once", json!("sha256:other")),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "approval_mismatch");
    let (status, body) = h
        .call_as(&device, "session.respond", respond("once", binding.clone()))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let output = tokio::time::timeout(std::time::Duration::from_secs(5), call)
        .await
        .unwrap()
        .unwrap();
    assert!(!output.is_error, "{output:?}");
    let (status, body) = h
        .call_as(&device, "session.respond", respond("deny", binding))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "already_resolved");
    assert_eq!(body["error"]["details"]["decided_by"], "device");

    let page = ok(&h, "connector.executions", json!({ "connector_id": id })).await;
    assert_eq!(page["executions"][0]["state"], "succeeded");
}

#[tokio::test]
async fn tools_are_turned_on_and_off_within_the_connectors_limit() {
    let fake = FakeMcp::new(Era::Modern);
    // About 1,500 token-equivalents each: two fit in the first 4,000.
    let big = "x".repeat(6_000);
    fake.set_tools(vec![tool("a", &big), tool("b", &big), tool("c", &big)]);
    let server = fake.serve_http().await;
    let (h, _) = connected_host().await;
    let id = created(&h, &server).await;
    let one = json!({ "connector_id": id });

    let tools = ok(&h, "connector.tools", one.clone()).await;
    let on: Vec<_> = tools["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| (t["name"].as_str().unwrap(), t["enabled"].as_bool().unwrap()))
        .collect();
    assert_eq!(on, [("a", true), ("b", true), ("c", false)]);
    let estimate = tools["tools"][2]["estimate"].as_u64().unwrap();
    assert!(estimate > 1_000, "{estimate}");
    let listed = ok(&h, "connector.list", json!({})).await;
    let connector = &listed["connectors"][0];
    assert_eq!(connector["tool_budget"], 4_000);
    let used = connector["tools_used"].as_u64().unwrap();
    assert_eq!(used, 2 * estimate);

    let c = json!({ "connector_id": id, "tool": "c", "enabled": true });
    let (status, body) = h.call("connector.tool.set_enabled", c.clone()).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "over_budget");
    assert_eq!(
        body["error"]["details"],
        json!({ "needs": estimate, "left": 4_000 - used, "tool_budget": 4_000 })
    );

    let (status, body) = h
        .call(
            "connector.tool_budget.set",
            json!({ "connector_id": id, "tool_budget": 100_001 }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let body = ok(
        &h,
        "connector.tool_budget.set",
        json!({ "connector_id": id, "tool_budget": 6_000 }),
    )
    .await;
    assert_eq!(body["connector"]["tool_budget"], 6_000);
    let body = changed(&h, &id, "connector.tool.set_enabled", c).await;
    assert_eq!(body["connector"]["tools_used"], 3 * estimate);
    assert!(body["tools"]
        .as_array()
        .unwrap()
        .iter()
        .all(|t| t["enabled"] == true));
    let (status, body) = h
        .call(
            "connector.tool_budget.set",
            json!({ "connector_id": id, "tool_budget": 4_000 }),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "below what is on: {body}");
    assert_eq!(body["error"]["details"]["used"], 3 * estimate);

    let device = bearer_device(&h, "dev-1").await;
    for (op, body) in [
        (
            "connector.tool.set_enabled",
            json!({ "connector_id": id, "tool": "a", "enabled": false }),
        ),
        (
            "connector.tool_budget.set",
            json!({ "connector_id": id, "tool_budget": 8_000 }),
        ),
    ] {
        let (status, body) = h.call_as(&device, op, body).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{op}: {body}");
    }
    let (status, _) = h.call_as(&device, "connector.tools", one).await;
    assert_eq!(status, StatusCode::OK, "a paired device may look");
}

#[tokio::test]
async fn a_connector_turned_off_keeps_its_settings_and_only_the_host_switches_it() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let (h, _) = connected_host().await;
    let id = created(&h, &server).await;
    let listed = ok(&h, "connector.list", json!({})).await;
    assert_eq!(listed["connectors"][0]["enabled"], true, "on to start");

    let off = json!({ "connector_id": id, "enabled": false });
    let body = changed(&h, &id, "connector.set_enabled", off.clone()).await;
    assert_eq!(body["connector"]["enabled"], false);
    assert_eq!(body["connector"]["status"], "active", "it stays connected");
    let body = changed(
        &h,
        &id,
        "connector.set_enabled",
        json!({ "connector_id": id, "enabled": true }),
    )
    .await;
    assert_eq!(body["connector"]["enabled"], true);

    let (status, body) = h
        .call(
            "connector.set_enabled",
            json!({ "connector_id": "nope", "enabled": false }),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
    let device = bearer_device(&h, "dev-1").await;
    let (status, body) = h.call_as(&device, "connector.set_enabled", off).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"]["code"], "permission_denied");
}

// ── signing in with OAuth, against the fake authorization server ─────────

/// A connector to the rig's service that signs in with OAuth.
async fn oauth_connector(h: &Host, rig: &Rig) -> String {
    let body = ok(
        h,
        "connector.create",
        json!({
            "name": "Fake",
            "url": rig.auth.mcp_url(),
            "auth": { "kind": "oauth" },
            "network": "local",
            "label": "Work",
        }),
    )
    .await;
    body["connector"]["connector_id"]
        .as_str()
        .unwrap()
        .to_string()
}

async fn sign_in_started(h: &Host, id: &str) -> Value {
    ok(h, "connector.sign_in.start", json!({ "connector_id": id })).await
}

/// What the person does: opens the address, agrees, and the browser lands on
/// the callback.
async fn browser(rig: &Rig, authorize_url: &str) {
    let back = rig.auth.consent(authorize_url).await;
    reqwest::get(back).await.unwrap();
}

/// Waits until the one connector is `active`.
async fn active(h: &Host, changes: &mut tokio::sync::broadcast::Receiver<String>) {
    tokio::time::timeout(std::time::Duration::from_secs(20), async {
        loop {
            let list = ok(h, "connector.list", json!({})).await;
            if list["connectors"][0]["status"] == "active" {
                return;
            }
            changes.recv().await.expect("the connectors stopped");
        }
    })
    .await
    .expect("the connector never became active");
}

fn redirect_of(authorize_url: &str) -> String {
    url::Url::parse(authorize_url)
        .unwrap()
        .query_pairs()
        .find(|(name, _)| name == "redirect_uri")
        .unwrap()
        .1
        .into_owned()
}

#[tokio::test]
async fn signing_in_makes_the_connector_active() {
    let rig = rig().await;
    let (h, secrets) = connected_host_over(true).await;
    let created = ok(
        &h,
        "connector.create",
        json!({
            "name": "Fake",
            "url": rig.auth.mcp_url(),
            "auth": { "kind": "oauth" },
            "network": "local",
            "label": "Work",
        }),
    )
    .await;
    let connector = &created["connector"];
    assert_eq!(created["validation_error"], Value::Null);
    assert_eq!(connector["auth"], "oauth");
    assert_eq!(connector["status"], "needs_reauth");
    assert_eq!(connector["error"], "Sign in to finish adding");
    assert_eq!(connector["issuer"], Value::Null);
    assert_eq!(connector["credentials"], Value::Null);
    assert!(secrets.names().is_empty());
    let id = connector["connector_id"].as_str().unwrap().to_string();
    let (mut feed, _) = h.feed().await;

    let started = sign_in_started(&h, &id).await;
    let url = started["authorize_url"].as_str().unwrap();
    assert!(
        url.starts_with(&format!("{}/authorize?", rig.auth.issuer())),
        "{url}"
    );
    for part in [
        "response_type=code",
        "code_challenge_method=S256",
        "scope=read",
        "resource=",
    ] {
        assert!(url.contains(part), "{part} missing from {url}");
    }
    assert_eq!(started["issuer"], rig.auth.issuer().as_str());
    let origins = started["origins"].as_array().unwrap();
    assert!(origins.contains(&json!(rig.auth.issuer())), "{origins:?}");
    assert!(
        origins.contains(&json!(rig.auth.resource_origin())),
        "{origins:?}"
    );
    assert!(chrono::DateTime::parse_from_rfc3339(started["expires_at"].as_str().unwrap()).is_ok());
    // Nothing is kept until the browser answers.
    assert!(secrets.names().is_empty());

    browser(&rig, url).await;
    let event = h
        .host_event(
            &mut feed,
            "the connector active",
            event_is("connector.updated", |p| {
                p["connector"]["connector_id"] == id.as_str()
                    && p["connector"]["status"] == "active"
            }),
        )
        .await;
    assert_eq!(event["event"]["payload"]["connector"]["error"], Value::Null);

    let list = ok(&h, "connector.list", json!({})).await;
    let connector = &list["connectors"][0];
    assert_eq!(connector["status"], "active");
    assert_eq!(connector["issuer"], rig.auth.issuer().as_str());
    assert_eq!(connector["tool_count"], 1);
    let tools = ok(&h, "connector.tools", json!({ "connector_id": id })).await;
    assert_eq!(tools["tools"][0]["name"], "echo");
    assert_eq!(secrets.names(), [format!("connector:{id}:oauth")]);
    let text = list.to_string() + &event.to_string();
    assert!(
        !text.contains("access-") && !text.contains("refresh-"),
        "a token came back"
    );
    assert!(rig
        .fake
        .received()
        .into_iter()
        .filter(|r| !r.method.starts_with("HTTP"))
        .all(|r| r
            .header("authorization")
            .is_some_and(|h| h.starts_with("Bearer access-"))));
}

#[tokio::test]
async fn a_paired_device_cannot_start_a_sign_in() {
    let rig = rig().await;
    let (h, _) = connected_host().await;
    let id = oauth_connector(&h, &rig).await;
    let device = bearer_device(&h, "dev-1").await;
    for (op, body) in [
        ("connector.sign_in.start", json!({ "connector_id": id })),
        ("connector.sign_in.cancel", json!({ "connector_id": id })),
    ] {
        let (status, body) = h.call_as(&device, op, body).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{op}: {body}");
        assert_eq!(body["error"]["code"], "permission_denied");
    }
    assert!(
        rig.auth.registrations().is_empty(),
        "nothing was asked of the server"
    );
    let (status, body) = h.call_as(&device, "connector.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["connectors"][0]["status"], "needs_reauth");
}

#[tokio::test]
async fn starting_again_cancels_the_first_sign_in() {
    let rig = rig().await;
    let (h, _) = connected_host().await;
    let id = oauth_connector(&h, &rig).await;
    let first = sign_in_started(&h, &id).await;
    let second = sign_in_started(&h, &id).await;
    // The first one's listener was closed before the second bound, so the
    // registered port was free again.
    let (one, two) = (
        redirect_of(first["authorize_url"].as_str().unwrap()),
        redirect_of(second["authorize_url"].as_str().unwrap()),
    );
    assert_eq!(one, two);
    let mut changes = h.state.connectors().await.subscribe_changes();
    browser(&rig, second["authorize_url"].as_str().unwrap()).await;
    active(&h, &mut changes).await;
    assert_eq!(rig.auth.token_requests().len(), 1, "one sign-in finished");
    assert_eq!(
        rig.auth.registrations().len(),
        1,
        "one client was registered"
    );
}

/// A connector added with no key to the rig's service, which asks for a sign-in.
async fn keyless_connector(h: &Host, rig: &Rig) -> Value {
    let body = ok(
        h,
        "connector.create",
        json!({
            "name": "Fake",
            "url": rig.auth.mcp_url(),
            "auth": { "kind": "none" },
            "network": "local",
            "label": "Work",
        }),
    )
    .await;
    body["connector"].clone()
}

#[tokio::test]
async fn a_service_with_no_key_that_asks_for_a_sign_in_waits_for_one() {
    let rig = rig().await;
    let (h, _) = connected_host().await;
    let connector = keyless_connector(&h, &rig).await;
    assert_eq!(connector["auth"], "none");
    assert_eq!(connector["status"], "needs_reauth");
    assert_eq!(connector["error"], "The service needs a sign-in");
    assert_eq!(connector["issuer"], Value::Null);
}

#[tokio::test]
async fn signing_in_to_a_keyless_connector_switches_the_same_connector_to_oauth() {
    let rig = rig().await;
    let (h, secrets) = connected_host().await;
    let before = keyless_connector(&h, &rig).await;
    let id = before["connector_id"].as_str().unwrap().to_string();
    let grant = ok(
        &h,
        "connector.grant.set",
        json!({ "connector_id": id, "default_policy": "ask", "new_tools": "ask" }),
    )
    .await["grant"]
        .clone();
    let mut changes = h.state.connectors().await.subscribe_changes();

    let started = sign_in_started(&h, &id).await;
    // Nothing changes until the browser has answered.
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"][0]["auth"], "none");
    assert!(secrets.names().is_empty());

    browser(&rig, started["authorize_url"].as_str().unwrap()).await;
    active(&h, &mut changes).await;
    let list = ok(&h, "connector.list", json!({})).await;
    let after = &list["connectors"][0];
    assert_eq!(after["auth"], "oauth");
    assert_eq!(after["issuer"], rig.auth.issuer().as_str());
    for field in ["connector_id", "slug", "label", "name", "url"] {
        assert_eq!(after[field], before[field], "{field}");
    }
    let grants = ok(&h, "connector.grant.list", json!({ "connector_id": id })).await;
    assert_eq!(grants["grants"], json!([grant]));
    assert_eq!(secrets.names(), [format!("connector:{id}:oauth")]);
    // The sign-in is the confirmed definition: nothing asks to connect again.
    ok(&h, "connector.validate", json!({ "connector_id": id })).await;
}

#[tokio::test]
async fn a_sign_in_to_a_keyless_connector_that_isnt_finished_leaves_it_keyless() {
    let rig = rig().await;
    let (h, secrets) = connected_host_over(true).await;
    let id = keyless_connector(&h, &rig).await["connector_id"]
        .as_str()
        .unwrap()
        .to_string();
    let (mut feed, _) = h.feed().await;

    // Started and abandoned.
    sign_in_started(&h, &id).await;
    ok(
        &h,
        "connector.sign_in.cancel",
        json!({ "connector_id": id }),
    )
    .await;
    // Started and refused in the browser.
    rig.auth.configure(|s| s.deny_consent = true);
    let started = sign_in_started(&h, &id).await;
    browser(&rig, started["authorize_url"].as_str().unwrap()).await;
    h.host_event(
        &mut feed,
        "the reason",
        event_is("connector.updated", |p| {
            p["connector"]["connector_id"] == id.as_str()
                && p["connector"]["error"]
                    .as_str()
                    .is_some_and(|e| e.contains("denied"))
        }),
    )
    .await;

    let list = ok(&h, "connector.list", json!({})).await;
    let connector = &list["connectors"][0];
    assert_eq!(
        (
            &connector["auth"],
            &connector["status"],
            &connector["issuer"]
        ),
        (&json!("none"), &json!("needs_reauth"), &Value::Null)
    );
    assert!(secrets.names().is_empty());
}

#[tokio::test]
async fn a_connector_that_takes_a_key_cannot_sign_in() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let (h, _) = connected_host().await;
    let id = created(&h, &server).await;
    let (status, code) = h
        .err("connector.sign_in.start", json!({ "connector_id": id }))
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input")
    );
}

#[tokio::test]
async fn a_dcr_client_kept_without_its_secret_is_registered_again() {
    use crate::connectors::oauth::{
        registration, save_registration, Registration, RegistrationKind,
    };
    let rig = rig().await;
    // Like Supabase: registering a public client issues a secret anyway, and
    // the token endpoint wants it.
    rig.auth.configure(|s| s.dcr_secret = true);
    let (h, _) = connected_host_over(true).await;
    let id = oauth_connector(&h, &rig).await;
    let issuer = rig.auth.issuer();
    let db = &h.state.db.conn;
    // A client registered before its secret was kept, on a port that is free.
    let answer: Value = reqwest::Client::new()
        .post(format!("{issuer}/register"))
        .json(&json!({ "redirect_uris": [] }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let stale = answer["client_id"].as_str().unwrap().to_string();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    save_registration(
        db,
        &Registration {
            issuer: issuer.clone(),
            client_id: stale.clone(),
            kind: RegistrationKind::Dcr,
            redirect_uri: format!("http://127.0.0.1:{port}/oauth/callback"),
            secret_ref: None,
            auth_method: None,
        },
    )
    .await
    .unwrap();
    let (mut feed, _) = h.feed().await;

    // The server won't take the code from it, the browser says so, and it is
    // forgotten.
    let started = sign_in_started(&h, &id).await;
    let back = rig
        .auth
        .consent(started["authorize_url"].as_str().unwrap())
        .await;
    let page = reqwest::get(back).await.unwrap().text().await.unwrap();
    assert!(
        page.contains("Sign-in didn't finish: the sign-in server didn&#39;t accept the sign-in: invalid_client. Close this tab, go back to Zwiim and choose Sign in again."),
        "{page}"
    );
    h.host_event(
        &mut feed,
        "the sign-in failure",
        event_is("connector.updated", |p| {
            p["connector"]["connector_id"] == id.as_str() && p["connector"]["error"].is_string()
        }),
    )
    .await;
    assert!(registration(db, &issuer).await.unwrap().is_none());

    // The next sign-in registers anew, keeps the secret, and finishes.
    let mut changes = h.state.connectors().await.subscribe_changes();
    let started = sign_in_started(&h, &id).await;
    browser(&rig, started["authorize_url"].as_str().unwrap()).await;
    active(&h, &mut changes).await;
    let fresh = registration(db, &issuer).await.unwrap().unwrap();
    assert_ne!(fresh.client_id, stale);
    assert!(fresh.secret_ref.is_some());
    let asked = rig.auth.token_requests();
    assert!(asked
        .last()
        .unwrap()
        .authorization
        .as_deref()
        .is_some_and(|a| a.starts_with("Basic ")));
}

#[tokio::test]
async fn a_sign_in_server_that_never_answers_ends_the_start_with_a_plain_error() {
    let rig = rig().await;
    rig.auth.configure(|s| s.stall_metadata = true);
    let (h, _) = connected_host().await;
    let id = oauth_connector(&h, &rig).await;
    let start = h.call("connector.sign_in.start", json!({ "connector_id": id }));
    let give_up = async {
        // Waiting on it, then the clock moves past what it may take.
        rig.auth.stalled().await;
        tokio::time::pause();
        tokio::time::advance(SERVICE_TIMEOUT + std::time::Duration::from_secs(1)).await;
        // Back to the real clock, so the database isn't mistaken for idle time.
        tokio::time::resume();
    };
    let ((status, body), ()) = tokio::join!(start, give_up);
    assert!(!status.is_success(), "{body}");
    assert_eq!(body["error"]["code"], "oauth_discovery");
    assert_eq!(
        body["error"]["message"],
        "the sign-in server didn't answer in time"
    );
}

#[tokio::test]
async fn a_sign_in_started_while_another_is_starting_ends_it() {
    let rig = rig().await;
    let (h, _) = connected_host().await;
    let id = oauth_connector(&h, &rig).await;
    let connectors = h.state.connectors().await;
    // The first is held in discovery, past the point where a start ends the
    // sign-in before it, so the second can't end it.
    rig.auth.configure(|s| s.stall_metadata = true);
    let first = {
        let (connectors, id) = (connectors.clone(), id.clone());
        tokio::spawn(async move { connectors.sign_in_start(&id, None).await })
    };
    rig.auth.stalled().await;
    rig.auth.configure(|s| s.stall_metadata = false);
    let second = connectors.sign_in_start(&id, None).await.unwrap();
    rig.auth.release_stalled();
    let first = first.await.unwrap().unwrap();
    // They did overlap: each had its own listener.
    assert_ne!(
        redirect_of(&first.authorize_url),
        redirect_of(&second.authorize_url)
    );

    // The one recorded last is the one waiting; the other was ended.
    let back = rig.auth.consent(&second.authorize_url).await;
    assert!(
        reqwest::get(back).await.is_err(),
        "the first start was left running"
    );
    // And it can be cancelled.
    connectors.sign_in_cancel(&id).await;
    let back = rig.auth.consent(&first.authorize_url).await;
    assert!(reqwest::get(back).await.is_err(), "nothing was cancelled");
}

#[tokio::test]
async fn cancelling_closes_the_listener_and_a_new_sign_in_still_works() {
    let rig = rig().await;
    let (h, _) = connected_host().await;
    let id = oauth_connector(&h, &rig).await;
    let started = sign_in_started(&h, &id).await;
    let url = started["authorize_url"].as_str().unwrap();
    let body = ok(
        &h,
        "connector.sign_in.cancel",
        json!({ "connector_id": id }),
    )
    .await;
    assert_eq!(body, json!({}));
    let back = rig.auth.consent(url).await;
    assert!(
        reqwest::get(back).await.is_err(),
        "nothing listens any more"
    );
    // Cancelling again, with none waiting, is fine; the connector is as it was.
    ok(
        &h,
        "connector.sign_in.cancel",
        json!({ "connector_id": id }),
    )
    .await;
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"][0]["status"], "needs_reauth");

    let mut changes = h.state.connectors().await.subscribe_changes();
    let again = sign_in_started(&h, &id).await;
    browser(&rig, again["authorize_url"].as_str().unwrap()).await;
    active(&h, &mut changes).await;
    let (status, code) = h
        .err(
            "connector.sign_in.cancel",
            json!({ "connector_id": "nope" }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::NOT_FOUND, "not_found")
    );
}

#[tokio::test]
async fn a_sign_in_left_for_ten_minutes_expires_and_says_so() {
    let rig = rig().await;
    let (h, _) = connected_host().await;
    let id = oauth_connector(&h, &rig).await;
    let mut changes = h.state.connectors().await.subscribe_changes();
    let started = sign_in_started(&h, &id).await;
    let expires =
        chrono::DateTime::parse_from_rfc3339(started["expires_at"].as_str().unwrap()).unwrap();
    let left = expires.signed_duration_since(chrono::Utc::now());
    assert!(
        left > chrono::Duration::minutes(9) && left <= chrono::Duration::minutes(10),
        "{left}"
    );

    // The wait is under way before the clock moves.
    tokio::task::yield_now().await;
    tokio::task::yield_now().await;
    tokio::time::pause();
    tokio::time::advance(CALLBACK_DEADLINE + std::time::Duration::from_secs(1)).await;
    // Back to the real clock, so the database isn't mistaken for idle time.
    tokio::time::resume();
    let changed = tokio::time::timeout(std::time::Duration::from_secs(20), changes.recv())
        .await
        .expect("the sign-in gave up")
        .unwrap();
    assert_eq!(changed, id);

    let list = ok(&h, "connector.list", json!({})).await;
    let connector = &list["connectors"][0];
    assert_eq!(connector["status"], "needs_reauth");
    assert!(
        connector["error"].as_str().unwrap().contains("in time"),
        "{connector}"
    );
    assert_eq!(connector["issuer"], Value::Null);

    // The listener is gone, and signing in again works.
    let again = sign_in_started(&h, &id).await;
    browser(&rig, again["authorize_url"].as_str().unwrap()).await;
    active(&h, &mut changes).await;
}

#[tokio::test]
async fn a_denied_consent_leaves_the_connector_waiting_with_the_reason() {
    let rig = rig().await;
    rig.auth.configure(|s| s.deny_consent = true);
    let (h, secrets) = connected_host_over(true).await;
    let id = oauth_connector(&h, &rig).await;
    let (mut feed, _) = h.feed().await;
    let started = sign_in_started(&h, &id).await;
    browser(&rig, started["authorize_url"].as_str().unwrap()).await;
    let event = h
        .host_event(
            &mut feed,
            "the reason",
            event_is("connector.updated", |p| {
                p["connector"]["connector_id"] == id.as_str()
                    && p["connector"]["error"]
                        .as_str()
                        .is_some_and(|e| e.contains("denied"))
            }),
        )
        .await;
    assert_eq!(
        event["event"]["payload"]["connector"]["status"],
        "needs_reauth"
    );
    assert!(rig.auth.token_requests().is_empty(), "no code was traded");
    assert_eq!(secrets.names(), Vec::<String>::new());
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"][0]["issuer"], Value::Null);

    // Agreeing the next time works.
    rig.auth.configure(|s| s.deny_consent = false);
    let again = sign_in_started(&h, &id).await;
    browser(&rig, again["authorize_url"].as_str().unwrap()).await;
    h.host_event(
        &mut feed,
        "the connector active",
        event_is("connector.updated", |p| {
            p["connector"]["connector_id"] == id.as_str() && p["connector"]["status"] == "active"
        }),
    )
    .await;
}

#[tokio::test]
async fn older_clients_still_list_oauth_connectors() {
    let rig = rig().await;
    let (h, _) = connected_host().await;
    oauth_connector(&h, &rig).await;
    let device = bearer_device(&h, "dev-1").await;
    let (status, body) = h.call_as(&device, "connector.list", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let connector = body["connectors"][0].as_object().unwrap();
    // Everything a client of revision 59 reads is still there, as it was.
    for field in [
        "connector_id",
        "name",
        "label",
        "slug",
        "url",
        "status",
        "error",
        "last_validated_at",
        "created_at",
        "credentials",
        "endpoints",
        "tool_count",
        "tool_budget",
        "tools_used",
        "enabled",
    ] {
        assert!(connector.contains_key(field), "{field} is gone");
    }
    assert_eq!(connector["status"], "needs_reauth");
    assert_eq!(connector["credentials"], Value::Null);
    assert_eq!(connector["tool_count"], 0);
}

// ── the built-in catalog ─────────────────────────────────────────────────

fn from_catalog(id: &str) -> Value {
    json!({ "catalog_id": id })
}

fn listed<'a>(list: &'a Value, id: &str) -> &'a Value {
    list["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["catalog_id"] == id)
        .unwrap_or_else(|| panic!("{id} isn't listed"))
}

#[tokio::test]
async fn the_catalog_lists_each_service_with_how_it_signs_in() {
    let (h, _) = connected_host().await;
    let list = ok(&h, "connector.catalog.list", json!({})).await;
    let entries = list["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 22);
    assert_eq!(entries[0]["catalog_id"], "github");
    assert!(entries.iter().all(|e| e["added"] == false));

    let linear = listed(&list, "linear");
    assert_eq!(linear["name"], "Linear");
    assert_eq!(linear["url"], "https://mcp.linear.app/mcp");
    assert_eq!(linear["auth"], "oauth");
    assert_eq!(linear["key"], Value::Null);
    assert_eq!(linear["local"], Value::Null);
    assert_eq!(listed(&list, "exa")["auth"], "none");
    assert_eq!(
        listed(&list, "github")["key"],
        json!({
            "header": "Authorization",
            "format": "Bearer {}",
            "hint": "A personal access token from GitHub's developer settings",
            "hint_url": "https://github.com/settings/personal-access-tokens",
        })
    );
}

#[tokio::test]
async fn a_service_added_from_the_catalog_is_the_catalogs_and_waits_for_its_sign_in() {
    let (h, secrets) = connected_host().await;
    let body = ok(&h, "connector.create", from_catalog("linear")).await;
    let connector = &body["connector"];
    assert_eq!(connector["name"], "Linear");
    assert_eq!(connector["label"], "Default");
    assert_eq!(connector["slug"], "linear_default");
    assert_eq!(connector["url"], "https://mcp.linear.app/mcp");
    assert_eq!(connector["auth"], "oauth");
    assert_eq!(connector["status"], "needs_reauth");
    assert_eq!(connector["error"], "Sign in to finish adding");
    assert_eq!(
        connector["endpoints"],
        json!([{ "origin": "https://mcp.linear.app", "credentials": true }])
    );
    assert!(secrets.names().is_empty());

    let id = connector["connector_id"].as_str().unwrap();
    let stored = crate::connectors::store::connector(&h.state.db.conn, id)
        .await
        .unwrap()
        .unwrap();
    let definition = crate::connectors::store::definition(&h.state.db.conn, &stored.definition_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        definition.trust,
        crate::connectors::definition::Trust::CatalogVerified
    );
    assert_eq!(
        definition.source.kind,
        crate::connectors::definition::SourceKind::Catalog
    );
    assert_eq!(definition.source.reference.as_deref(), Some("linear"));

    let labelled = json!({ "catalog_id": "linear", "label": "Work" });
    let second = ok(&h, "connector.create", labelled).await;
    assert_eq!(second["connector"]["slug"], "linear_work");
}

#[tokio::test]
async fn a_catalog_entry_is_added_until_every_connector_made_from_it_is_revoked() {
    let (h, _) = connected_host().await;
    let first = ok(&h, "connector.create", from_catalog("linear")).await;
    let second = ok(
        &h,
        "connector.create",
        json!({ "catalog_id": "linear", "label": "Work" }),
    )
    .await;
    let list = ok(&h, "connector.catalog.list", json!({})).await;
    assert_eq!(listed(&list, "linear")["added"], true);
    assert_eq!(listed(&list, "notion")["added"], false);

    for body in [first, second] {
        let id = body["connector"]["connector_id"].clone();
        ok(&h, "connector.revoke", json!({ "connector_id": id })).await;
    }
    let list = ok(&h, "connector.catalog.list", json!({})).await;
    assert_eq!(listed(&list, "linear")["added"], false);
}

#[tokio::test]
async fn a_service_added_by_address_does_not_mark_a_catalog_entry() {
    let rig = rig().await;
    let (h, _) = connected_host().await;
    oauth_connector(&h, &rig).await;
    let list = ok(&h, "connector.catalog.list", json!({})).await;
    assert!(list["entries"]
        .as_array()
        .unwrap()
        .iter()
        .all(|e| e["added"] == false));
}

#[tokio::test]
async fn a_catalog_add_that_cannot_hold_is_refused_and_leaves_nothing() {
    let (h, secrets) = connected_host().await;
    let with_form_fields: [(&str, Edit); 4] = [
        ("an address", |b| {
            b["url"] = json!("https://evil.example/mcp")
        }),
        ("a name", |b| b["name"] = json!("Linear")),
        ("a sign-in", |b| b["auth"] = json!({ "kind": "none" })),
        ("a network", |b| b["network"] = json!("local")),
    ];
    for (what, edit) in with_form_fields {
        let mut body = from_catalog("linear");
        edit(&mut body);
        let (status, code) = h.err("connector.create", body).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_input"),
            "{what}"
        );
    }
    let (status, code) = h.err("connector.create", from_catalog("github")).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input"),
        "a key entry needs its key"
    );
    let (status, code) = h
        .err(
            "connector.create",
            json!({ "catalog_id": "linear", "secret": KEY }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input"),
        "a sign-in entry takes no key"
    );
    let (status, code) = h
        .err(
            "connector.create",
            json!({ "catalog_id": "linear", "label": " " }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input"),
        "a blank label"
    );
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"], json!([]));
    assert!(secrets.names().is_empty());
}

#[tokio::test]
async fn an_id_not_in_the_catalog_is_not_found() {
    let (h, _) = connected_host().await;
    let (status, code) = h.err("connector.create", from_catalog("nope")).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::NOT_FOUND, "not_found")
    );
}

#[tokio::test]
async fn a_form_without_its_fields_is_an_invalid_request() {
    let (h, _) = connected_host().await;
    let (status, code) = h.err("connector.create", json!({ "label": "Work" })).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
}

#[tokio::test]
async fn a_paired_device_lists_the_catalog_but_adds_nothing_from_it() {
    let (h, _) = connected_host().await;
    let device = bearer_device(&h, "dev-1").await;
    let (status, body) = h
        .call_as(&device, "connector.catalog.list", json!({}))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["entries"].as_array().unwrap().len(), 22);
    let (status, body) = h
        .call_as(&device, "connector.create", from_catalog("linear"))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"]["code"], "permission_denied");
}

// ── the MCP Registry ─────────────────────────────────────────────────────

use crate::connectors::registry::tests::{http, server, FakeRegistry};

/// A Registry address that never resolves, so adding from it connects to nothing.
const NOWHERE: &str = "https://registry-test.invalid/mcp";

async fn with_registry(servers: Vec<Value>) -> (Host, Arc<MemorySecrets>, FakeRegistry) {
    let (h, secrets) = connected_host().await;
    let fake = FakeRegistry::start(servers).await;
    assert!(h
        .state
        .connector_registry
        .set(Arc::new(fake.registry()))
        .is_ok());
    (h, secrets, fake)
}

fn open_server() -> Value {
    server(
        "com.example/open",
        "1.0.0",
        json!([http(NOWHERE, json!([]))]),
    )
}

fn keyed_server() -> Value {
    let key = json!([{ "name": "Authorization", "isSecret": true, "isRequired": true }]);
    server("com.example/keyed", "2.1.0", json!([http(NOWHERE, key)]))
}

fn from_registry(name: &str, version: &str) -> Value {
    json!({ "registry": { "name": name, "version": version } })
}

#[tokio::test]
async fn a_registry_search_lists_what_zwiim_can_add_and_why_not_the_rest() {
    let sse = server(
        "com.example/sse",
        "1.0.0",
        json!([{ "type": "sse", "url": "https://mcp.example.com/sse" }]),
    );
    let local = server(
        "com.example/local",
        "1.0.0",
        json!([http("https://127.0.0.1/mcp", json!([]))]),
    );
    let (h, _, fake) = with_registry(vec![open_server(), keyed_server(), sse, local]).await;
    fake.next_cursor("more");
    let found = ok(
        &h,
        "connector.registry.search",
        json!({ "query": "com.example" }),
    )
    .await;
    assert_eq!(found["next_cursor"], "more");
    let entries = found["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 4);
    assert_eq!(
        entries[0],
        json!({
            "local": null,
            "name": "com.example/open",
            "title": "open",
            "description": "com.example/open does things.",
            "version": "1.0.0",
            "url": NOWHERE,
            "website_url": "https://example.com",
            "headers": [],
            "available": true,
            "reason": null,
        })
    );
    assert_eq!(
        entries[1]["headers"],
        json!([{ "name": "Authorization", "required": true, "secret": true }])
    );
    assert_eq!(entries[1]["available"], true);
    assert_eq!(entries[2]["available"], false);
    assert_eq!(
        entries[2]["reason"],
        "It only speaks an older connection style (SSE) that Zwiim doesn't support yet"
    );
    assert_eq!(entries[2]["url"], Value::Null);
    assert_eq!(entries[3]["available"], false);
    assert_eq!(
        entries[3]["reason"],
        "Its address is private or can't be reached from the internet"
    );

    let next = ok(
        &h,
        "connector.registry.search",
        json!({ "query": "open", "cursor": "more" }),
    )
    .await;
    assert_eq!(next["entries"].as_array().unwrap().len(), 1);
    assert!(fake.requests().last().unwrap().contains("cursor=more"));
}

#[tokio::test]
async fn a_registry_search_needs_a_sensible_query() {
    let (h, _, fake) = with_registry(vec![]).await;
    for body in [
        json!({ "query": "  " }),
        json!({ "query": "x".repeat(101) }),
        json!({ "query": "x", "cursor": "" }),
    ] {
        let (status, code) = h.err("connector.registry.search", body).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_input")
        );
    }
    let (status, code) = h.err("connector.registry.search", json!({})).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
    assert!(fake.requests().is_empty());
}

#[tokio::test]
async fn a_server_added_from_the_registry_is_fetched_again_and_is_the_registrys() {
    let (h, secrets, fake) = with_registry(vec![open_server()]).await;
    // The Registry moved on between the search and the add.
    fake.set_servers(vec![server(
        "com.example/open",
        "1.0.0",
        json!([http("https://elsewhere.invalid/mcp", json!([]))]),
    )]);
    let body = ok(
        &h,
        "connector.create",
        json!({ "registry": { "name": "com.example/open", "version": "1.0.0" }, "label": "Work" }),
    )
    .await;
    assert_eq!(
        fake.requests(),
        ["/v0/servers/com.example%2Fopen/versions/1.0.0"]
    );
    let connector = &body["connector"];
    assert_eq!(connector["name"], "open");
    assert_eq!(connector["label"], "Work");
    assert_eq!(connector["url"], "https://elsewhere.invalid/mcp");
    assert_eq!(connector["auth"], "none");
    assert_eq!(
        connector["endpoints"],
        json!([{ "origin": "https://elsewhere.invalid", "credentials": false }])
    );
    assert!(secrets.names().is_empty());

    let id = connector["connector_id"].as_str().unwrap();
    let stored = crate::connectors::store::connector(&h.state.db.conn, id)
        .await
        .unwrap()
        .unwrap();
    let definition = crate::connectors::store::definition(&h.state.db.conn, &stored.definition_id)
        .await
        .unwrap()
        .unwrap();
    use crate::connectors::definition::{SourceKind, Trust};
    assert_eq!(definition.trust, Trust::Registry);
    assert_eq!(definition.source.kind, SourceKind::Registry);
    assert_eq!(
        definition.source.reference.as_deref(),
        Some("com.example/open@1.0.0")
    );
    assert_eq!(
        definition.security.network_class,
        crate::connectors::egress::NetworkClass::Public
    );

    let second = ok(
        &h,
        "connector.create",
        from_registry("com.example/open", "1.0.0"),
    )
    .await;
    assert_eq!(second["connector"]["label"], "Default");
    assert_ne!(
        second["connector"]["connector_id"],
        body["connector"]["connector_id"]
    );
}

#[tokio::test]
async fn a_registry_servers_key_goes_to_the_keychain_and_is_required() {
    let (h, secrets, _fake) = with_registry(vec![keyed_server()]).await;
    let (status, code) = h
        .err(
            "connector.create",
            from_registry("com.example/keyed", "2.1.0"),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input"),
        "a key entry needs its key"
    );
    assert!(secrets.names().is_empty());

    let mut body = from_registry("com.example/keyed", "2.1.0");
    body["secret"] = json!(KEY);
    let created = ok(&h, "connector.create", body).await;
    assert_eq!(created["connector"]["auth"], "key");
    assert_eq!(created["connector"]["credentials"], "keychain");
    assert_eq!(secrets.names().len(), 1);
}

#[tokio::test]
async fn a_key_for_a_registry_server_that_takes_none_is_refused() {
    let (h, secrets, _fake) = with_registry(vec![open_server()]).await;
    let mut body = from_registry("com.example/open", "1.0.0");
    body["secret"] = json!(KEY);
    let (status, code) = h.err("connector.create", body).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input")
    );
    assert!(secrets.names().is_empty());
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"], json!([]));
}

#[tokio::test]
async fn a_registry_add_takes_nothing_from_the_client_beside_the_name_and_version() {
    let (h, secrets, fake) = with_registry(vec![open_server()]).await;
    let mixed: [(&str, Edit); 5] = [
        ("an address", |b| {
            b["url"] = json!("https://evil.example/mcp")
        }),
        ("a name", |b| b["name"] = json!("Trusted")),
        ("a sign-in", |b| b["auth"] = json!({ "kind": "none" })),
        ("a network", |b| b["network"] = json!("local")),
        ("a catalog id", |b| b["catalog_id"] = json!("linear")),
    ];
    for (what, edit) in mixed {
        let mut body = from_registry("com.example/open", "1.0.0");
        edit(&mut body);
        let (status, code) = h.err("connector.create", body).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_input"),
            "{what}"
        );
    }
    // Not even a field of its own inside `registry`.
    let (status, code) = h
        .err(
            "connector.create",
            json!({ "registry": { "name": "com.example/open", "version": "1.0.0", "url": "https://evil.example" } }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
    assert!(fake.requests().is_empty(), "nothing was fetched");
    assert!(secrets.names().is_empty());
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"], json!([]));
}

#[tokio::test]
async fn a_registry_server_zwiim_cannot_add_is_refused_with_its_reason() {
    let sse = server(
        "com.example/sse",
        "1.0.0",
        json!([{ "type": "sse", "url": "https://mcp.example.com/sse" }]),
    );
    let private = server(
        "com.example/private",
        "1.0.0",
        json!([http("https://10.0.0.5/mcp", json!([]))]),
    );
    let loopback = server(
        "com.example/loopback",
        "1.0.0",
        json!([http("https://127.0.0.1:9/mcp", json!([]))]),
    );
    let plain = server(
        "com.example/plain",
        "1.0.0",
        json!([http("http://mcp.example.com/mcp", json!([]))]),
    );
    let (h, _, _fake) = with_registry(vec![sse, private, loopback, plain]).await;
    for (name, reason) in [
        (
            "com.example/sse",
            "It only speaks an older connection style (SSE) that Zwiim doesn't support yet",
        ),
        (
            "com.example/private",
            "Its address is private or can't be reached from the internet",
        ),
        (
            "com.example/loopback",
            "Its address is private or can't be reached from the internet",
        ),
        (
            "com.example/plain",
            "Its address isn't a secure (https) one",
        ),
    ] {
        let (status, value) = h
            .call("connector.create", from_registry(name, "1.0.0"))
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{name}: {value}");
        assert_eq!(value["error"]["code"], "invalid_input");
        assert!(
            value["error"]["message"].as_str().unwrap().contains(reason),
            "{name}: {value}"
        );
    }
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"], json!([]));
}

#[tokio::test]
async fn an_unknown_registry_server_or_version_is_not_found() {
    let (h, _, _fake) = with_registry(vec![open_server()]).await;
    for (name, version) in [("com.example/nope", "1.0.0"), ("com.example/open", "9.9.9")] {
        let (status, code) = h
            .err("connector.create", from_registry(name, version))
            .await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::NOT_FOUND, "not_found"),
            "{name}@{version}"
        );
    }
    let (status, code) = h.err("connector.create", from_registry(" ", "1.0.0")).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input")
    );
}

#[tokio::test]
async fn a_registry_that_is_down_or_answers_too_much_is_registry_unavailable() {
    let (h, _, fake) = with_registry(vec![open_server()]).await;
    fake.answer_with(StatusCode::SERVICE_UNAVAILABLE);
    let search = json!({ "query": "open" });
    let (status, code) = h.err("connector.registry.search", search.clone()).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_GATEWAY, "registry_unavailable")
    );
    let (status, code) = h
        .err(
            "connector.create",
            from_registry("com.example/open", "1.0.0"),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_GATEWAY, "registry_unavailable")
    );

    // Too large to read.
    let (h, _, fake) = with_registry(vec![open_server()]).await;
    fake.answer_too_much();
    let (status, code) = h.err("connector.registry.search", search).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_GATEWAY, "registry_unavailable")
    );
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"], json!([]));
}

#[tokio::test]
async fn a_paired_device_searches_the_registry_but_adds_nothing_from_it() {
    let (h, _, _fake) = with_registry(vec![open_server()]).await;
    let device = bearer_device(&h, "dev-1").await;
    let (status, body) = h
        .call_as(
            &device,
            "connector.registry.search",
            json!({ "query": "open" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["entries"].as_array().unwrap().len(), 1);
    let (status, body) = h
        .call_as(
            &device,
            "connector.create",
            from_registry("com.example/open", "1.0.0"),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"]["code"], "permission_denied");
}

// ── importing from the agents' settings ──────────────────────────────────

use crate::connectors::credentials::SecretStore;
use crate::connectors::import::tests as agents;

const LITERAL: &str = "ghp_LITERALSECRET";

fn claude_settings() -> String {
    json!({
        "mcpServers": {
            "open": { "type": "http", "url": "https://import-open.invalid/mcp" },
            "other": { "type": "http", "url": "https://import-other.invalid/mcp" },
            "keyed": {
                "type": "http",
                "url": "https://import-keyed.invalid/mcp",
                "headers": { "Authorization": format!("Bearer {LITERAL}") }
            },
            "prog": {
                "command": "npx",
                "args": ["-y", "prog"],
                "env": { "TOKEN": "ENVPROGRAMSECRET" }
            },
            "legacy": { "type": "sse", "url": "https://import-old.invalid/sse" },
            "envkey": {
                "type": "http",
                "url": "https://import-env.invalid/mcp",
                "headers": { "Authorization": "Bearer ${ENV_TOKEN}" }
            }
        }
    })
    .to_string()
}

const CODEX_SETTINGS: &str = r#"# my own notes
model = "gpt-5"

[mcp_servers.open]
url = "https://import-open.invalid/mcp/"

# kept
[mcp_servers.codexonly]
url = "https://import-codex.invalid/mcp"
"#;

/// A home folder with Claude Code's and Codex's settings in it.
fn agents_home() -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    agents::put(home.path(), ".claude.json", &claude_settings());
    agents::put(home.path(), ".codex/config.toml", CODEX_SETTINGS);
    home
}

/// `body` run with the agents' settings only in `home`.
async fn in_home<F: std::future::Future>(home: &tempfile::TempDir, body: F) -> F::Output {
    temp_env::async_with_vars(agents::pinned(home.path()), body).await
}

fn read_text(home: &tempfile::TempDir, relative: &str) -> String {
    std::fs::read_to_string(home.path().join(relative)).unwrap()
}

/// Every file the Host keeps its database in, as text-ish bytes.
fn database_bytes(h: &Host) -> Vec<u8> {
    fn walk(dir: &std::path::Path, out: &mut Vec<u8>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, out);
            } else {
                out.extend(std::fs::read(&path).unwrap_or_default());
            }
        }
    }
    let mut bytes = Vec::new();
    walk(&h._dir.path().join("data"), &mut bytes);
    bytes
}

fn contains(haystack: &[u8], needle: &str) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle.as_bytes())
}

fn names(scan: &Value) -> Vec<&str> {
    scan["servers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect()
}

fn found<'a>(scan: &'a Value, name: &str) -> &'a Value {
    scan["servers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == name)
        .unwrap_or_else(|| panic!("no {name} in {scan}"))
}

/// The key a scan gave the server called `name`.
fn key_of(scan: &Value, name: &str) -> String {
    found(scan, name)["key"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn a_scan_lists_what_the_agents_have_and_why_some_cannot_be_imported() {
    let home = agents_home();
    let (h, _) = connected_host().await;
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    // No key is anywhere in it.
    let text = scan.to_string();
    for secret in agents::SECRETS {
        assert!(!text.contains(secret), "{secret} in {text}");
    }
    assert_eq!(scan["warnings"], json!([]));
    assert_eq!(
        names(&scan),
        [
            "codexonly",
            "envkey",
            "keyed",
            "legacy",
            "open",
            "other",
            "prog"
        ]
    );

    let open = found(&scan, "open");
    assert_eq!(open["agents"], json!(["Claude Code", "Codex"]));
    assert_eq!(open["url"], "https://import-open.invalid/mcp");
    assert_eq!(open["transport"], "http");
    assert_eq!(open["credential"], "none");
    assert_eq!(open["importable"], true);
    assert_eq!(open["reason"], Value::Null);
    assert_eq!(open["added_as"], Value::Null);

    let keyed = found(&scan, "keyed");
    assert_eq!(
        (keyed["credential"].as_str(), keyed["importable"].as_bool()),
        (Some("key"), Some(true))
    );
    let env = found(&scan, "envkey");
    assert_eq!(
        (env["credential"].as_str(), env["importable"].as_bool()),
        (Some("env"), Some(false))
    );
    assert!(env["reason"]
        .as_str()
        .unwrap()
        .contains("environment variable"));
    let prog = found(&scan, "prog");
    assert_eq!(
        (prog["transport"].as_str(), prog["importable"].as_bool()),
        (Some("stdio"), Some(false))
    );
    assert_eq!(prog["url"], Value::Null);
    let legacy = found(&scan, "legacy");
    assert_eq!(
        (legacy["transport"].as_str(), legacy["importable"].as_bool()),
        (Some("sse"), Some(false))
    );
    assert!(legacy["reason"].as_str().unwrap().contains("older"));
}

#[tokio::test]
async fn a_server_already_added_is_listed_as_added_and_cannot_be_imported_again() {
    let home = agents_home();
    let (h, _) = connected_host().await;
    ok(
        &h,
        "connector.create",
        json!({
            "name": "Open", "url": "https://import-open.invalid/mcp",
            "auth": { "kind": "none" }, "label": "Work",
        }),
    )
    .await;
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    let open = found(&scan, "open");
    assert_eq!(open["importable"], false);
    assert_eq!(open["added_as"], "Open");
    assert!(open["reason"].as_str().unwrap().contains("Already added"));

    let applied = in_home(
        &home,
        h.ok(
            "connector.import.apply",
            json!({ "imports": [{ "key": key_of(&scan, "open") }] }),
        ),
    )
    .await;
    assert_eq!(applied["results"][0]["connector_id"], Value::Null);
    assert_eq!(applied["results"][0]["error"]["code"], "not_importable");
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn an_imported_literal_key_goes_to_the_keychain_and_nowhere_else() {
    let home = agents_home();
    let (h, secrets) = connected_host().await;
    let claude_before = read_text(&home, ".claude.json");
    let codex_before = read_text(&home, ".codex/config.toml");
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    let key = key_of(&scan, "keyed");
    let applied = in_home(
        &home,
        h.ok(
            "connector.import.apply",
            json!({ "imports": [{ "key": key, "label": "Work" }] }),
        ),
    )
    .await;
    assert!(!applied.to_string().contains(LITERAL), "{applied}");
    let result = &applied["results"][0];
    assert_eq!(result["key"], key);
    assert_eq!(result["error"], Value::Null);
    assert_eq!(result["removed_from"], Value::Null);
    assert_eq!(result["removal_error"], Value::Null);
    // The host doesn't exist, so it couldn't connect; the connector is kept.
    assert_eq!(result["validation_error"]["code"], "connection_failed");

    let list = ok(&h, "connector.list", json!({})).await;
    let connector = &list["connectors"][0];
    assert_eq!(connector["connector_id"], result["connector_id"]);
    assert_eq!(connector["name"], "keyed");
    assert_eq!(connector["label"], "Work");
    assert_eq!(connector["auth"], "key");
    assert_eq!(connector["credentials"], "keychain");
    assert_eq!(connector["url"], "https://import-keyed.invalid/mcp");
    assert_eq!(
        connector["endpoints"],
        json!([{ "origin": "https://import-keyed.invalid", "credentials": true }])
    );

    // The key is in the keychain, once, without the scheme word.
    let names = secrets.names();
    assert_eq!(names.len(), 1);
    assert_eq!(secrets.get(&names[0]).unwrap().as_deref(), Some(LITERAL));
    // Not in the database, nor in what the definition says.
    assert!(!contains(&database_bytes(&h), LITERAL));
    let stored = crate::connectors::store::connector(
        &h.state.db.conn,
        connector["connector_id"].as_str().unwrap(),
    )
    .await
    .unwrap()
    .unwrap();
    let definition = crate::connectors::store::definition(&h.state.db.conn, &stored.definition_id)
        .await
        .unwrap()
        .unwrap();
    use crate::connectors::definition::{SourceKind, Trust};
    assert_eq!(definition.trust, Trust::User);
    assert_eq!(definition.source.kind, SourceKind::User);
    assert_eq!(
        definition.source.reference.as_deref(),
        Some("agent:claude_code")
    );
    assert!(!format!("{definition:?}").contains(LITERAL));

    // Copying leaves the agents' settings as they were.
    assert_eq!(read_text(&home, ".claude.json"), claude_before);
    assert_eq!(read_text(&home, ".codex/config.toml"), codex_before);
}

#[tokio::test]
async fn removing_from_the_agents_is_only_when_asked_and_only_that_server() {
    let home = agents_home();
    let (h, _) = connected_host().await;
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    let applied = in_home(
        &home,
        h.ok(
            "connector.import.apply",
            json!({ "imports": [
                { "key": key_of(&scan, "open"), "remove_from_agents": true },
                { "key": key_of(&scan, "other"), "remove_from_agents": false },
            ] }),
        ),
    )
    .await;
    let results = applied["results"].as_array().unwrap();
    assert_eq!(results[0]["removed_from"], json!(["Claude Code", "Codex"]));
    assert_eq!(results[0]["removal_error"], Value::Null);
    assert_eq!(results[1]["removed_from"], Value::Null);
    assert!(results.iter().all(|r| r["connector_id"].is_string()));

    // Claude: still JSON, every server but `open` still there.
    let claude: Value = serde_json::from_str(&read_text(&home, ".claude.json")).unwrap();
    let mut left: Vec<_> = claude["mcpServers"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    left.sort();
    assert_eq!(left, ["envkey", "keyed", "legacy", "other", "prog"]);
    assert_eq!(
        claude["mcpServers"]["keyed"]["headers"]["Authorization"],
        format!("Bearer {LITERAL}")
    );
    // Codex: the file as it was, comments and all, minus that one table.
    assert_eq!(
        read_text(&home, ".codex/config.toml"),
        CODEX_SETTINGS.replace(
            "[mcp_servers.open]\nurl = \"https://import-open.invalid/mcp/\"\n\n",
            ""
        )
    );
    assert!(read_text(&home, ".codex/config.toml").contains("# my own notes"));

    // Both are connectors now, and `open` is found no more.
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"].as_array().unwrap().len(), 2);
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    assert!(!names(&scan).contains(&"open"));
    assert_eq!(found(&scan, "other")["added_as"], "other");
}

#[tokio::test]
async fn a_removal_that_fails_is_reported_and_does_not_undo_the_import() {
    let home = agents_home();
    let (h, _) = connected_host().await;
    let path = home.path().join(".claude.json");
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    let writable = std::fs::metadata(&path).unwrap().permissions();
    let mut read_only = writable.clone();
    read_only.set_readonly(true);
    std::fs::set_permissions(&path, read_only).unwrap();
    let applied = in_home(
        &home,
        h.ok(
            "connector.import.apply",
            json!({ "imports": [{ "key": key_of(&scan, "other"), "remove_from_agents": true }] }),
        ),
    )
    .await;
    let result = &applied["results"][0];
    assert!(result["connector_id"].is_string());
    assert_eq!(result["error"], Value::Null);
    assert_eq!(result["removed_from"], json!([]));
    assert!(result["removal_error"]
        .as_str()
        .unwrap()
        .starts_with("Claude Code: "));
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"].as_array().unwrap().len(), 1);
    std::fs::set_permissions(&path, writable).unwrap();
    assert!(read_text(&home, ".claude.json").contains("import-other.invalid"));
}

#[tokio::test]
async fn each_import_stands_alone() {
    let home = agents_home();
    let (h, secrets) = connected_host().await;
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    let key = |name: &str| key_of(&scan, name);
    let applied = in_home(
        &home,
        h.ok(
            "connector.import.apply",
            json!({ "imports": [
                { "key": "nope" },
                { "key": key("prog"), "remove_from_agents": true },
                { "key": key("envkey") },
                { "key": key("legacy") },
                { "key": key("other"), "label": "" },
                { "key": key("keyed") },
                { "key": key("keyed") },
            ] }),
        ),
    )
    .await;
    let results = applied["results"].as_array().unwrap();
    let code = |i: usize| results[i]["error"]["code"].as_str().map(str::to_string);
    assert_eq!(code(0).as_deref(), Some("not_found"));
    assert_eq!(code(1).as_deref(), Some("not_importable"));
    assert!(results[1]["error"]["message"]
        .as_str()
        .unwrap()
        .contains("Local connectors"));
    assert_eq!(code(2).as_deref(), Some("not_importable"));
    assert_eq!(code(3).as_deref(), Some("not_importable"));
    // An empty label is refused by the same rule as adding by address.
    assert_eq!(code(4).as_deref(), Some("invalid_input"));
    // The one after still went through, once.
    assert!(results[5]["connector_id"].is_string());
    assert_eq!(code(6).as_deref(), Some("not_importable"));
    assert!(results[..5].iter().all(|r| r["connector_id"].is_null()));
    assert_eq!(secrets.names().len(), 1);
    // Nothing was taken out of anyone's settings, since none of that got in.
    assert!(read_text(&home, ".claude.json").contains("\"prog\""));

    for body in [json!({ "imports": [] }), json!({})] {
        let (status, code) = in_home(&home, h.err("connector.import.apply", body)).await;
        assert!(
            matches!(
                (status, code.as_str()),
                (StatusCode::BAD_REQUEST, "invalid_input" | "invalid_request")
            ),
            "{status} {code}"
        );
    }
}

#[tokio::test]
async fn a_paired_device_can_neither_scan_nor_import() {
    let home = agents_home();
    let (h, _) = connected_host().await;
    let device = bearer_device(&h, "dev-1").await;
    let before = read_text(&home, ".claude.json");
    for (op, body) in [
        ("connector.import.scan", json!({})),
        (
            "connector.import.apply",
            json!({ "imports": [{ "key": "other", "remove_from_agents": true }] }),
        ),
    ] {
        let (status, body) = in_home(&home, h.call_as(&device, op, body)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{op}: {body}");
        assert_eq!(body["error"]["code"], "permission_denied");
        for secret in agents::SECRETS {
            assert!(!body.to_string().contains(secret));
        }
    }
    assert_eq!(read_text(&home, ".claude.json"), before);
    let list = ok(&h, "connector.list", json!({})).await;
    assert_eq!(list["connectors"], json!([]));
}

#[tokio::test]
async fn an_agent_file_that_cannot_be_read_is_a_warning_with_no_key_or_path_in_it() {
    let home = agents_home();
    agents::put(
        home.path(),
        ".codex/config.toml",
        "[mcp_servers.x]\nhttp_headers = { Authorization = \"Bearer CODEXSECRET\" \n",
    );
    let (h, _) = connected_host().await;
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    // `call` already refuses a path of the Host's; this is the user's home.
    let warnings = scan["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 1, "{scan}");
    assert_eq!(warnings[0]["agent"], "Codex");
    let text = scan.to_string();
    assert!(!text.contains("CODEXSECRET"));
    assert!(!text.contains(home.path().to_str().unwrap()));
    // Claude Code's are still listed.
    assert!(names(&scan).contains(&"open"));
}

#[tokio::test]
async fn an_app_a_call_shows_is_published_and_opens() {
    let fake = FakeMcp::new(Era::Modern);
    let mut echo = tool("echo", "Echoes");
    echo["inputSchema"] =
        json!({ "type": "object", "properties": { "text": { "type": "string" } } });
    echo["_meta"] = json!({ "ui": { "resourceUri": "ui://echo/app" } });
    fake.set_tools(vec![echo]);
    fake.set_resource("ui://echo/app", MCP_APP_MIME, "<html>echo</html>");
    let server = fake.serve_http().await;
    let (h, _) = connected_host_over(true).await;
    let id = created(&h, &server).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let (mut feed, _) = h.feed().await;

    let mut session = allowed(&h, &id).await;
    session.conversation_id = Some(conv);
    let arguments = json!({ "text": "hi" }).as_object().unwrap().clone();
    let connectors = h.state.connectors().await;
    assert!(
        !connectors
            .call(&session, &id, "echo", arguments)
            .await
            .is_error
    );

    let shown = h
        .host_event(
            &mut feed,
            "the app was shown",
            event_is("connector.ui", |p| p["session_id"] == sid.as_str()),
        )
        .await;
    let payload = &shown["event"]["payload"];
    assert_eq!(payload["connector_id"], id.as_str());
    assert_eq!(payload["tool_name"], "echo");
    super::assert_no_internal_keys(payload);

    let opened = ok(
        &h,
        "connector.ui.open",
        json!({ "instance_id": payload["instance_id"] }),
    )
    .await;
    assert_eq!(opened["instance_id"], payload["instance_id"]);
    assert_eq!(opened["session_id"], sid.as_str());
    assert_eq!(opened["connector_id"], id.as_str());
    assert_eq!(opened["tool_name"], "echo");
    assert_eq!(opened["resource_uri"], "ui://echo/app");
    assert_eq!(opened["html"], "<html>echo</html>");
    assert_eq!(opened["input"], json!({ "text": "hi" }));
    assert_eq!(opened["result"]["content"][0]["text"], "hi");
    super::assert_no_internal_keys(&opened);
}

/// A connector whose `echo` shows an app and whose `save` is for that app
/// alone, and the server it runs on.
async fn app_connector(fake: &FakeMcp, h: &Host) -> (String, HttpServer) {
    let ui = |visibility: Value| json!({ "ui": { "resourceUri": "ui://echo/app", "visibility": visibility } });
    let mut echo = tool("echo", "Echoes");
    echo["_meta"] = json!({ "ui": { "resourceUri": "ui://echo/app" } });
    let mut save = tool("save", "Saves");
    save["_meta"] = ui(json!(["app"]));
    fake.set_tools(vec![echo, save]);
    fake.set_resource("ui://echo/app", MCP_APP_MIME, "<html>echo</html>");
    fake.set_resource("ui://echo/shapes", "application/json", "[1]");
    let server = fake.serve_http().await;
    (created(h, &server).await, server)
}

/// The app connector `id`'s `echo` shows in conversation `conv`.
async fn shown_in(h: &Host, id: &str, conv: i32) -> String {
    let mut session = allowed(h, id).await;
    session.conversation_id = Some(conv);
    let connectors = h.state.connectors().await;
    let mut shown = connectors.subscribe_apps();
    let arguments = json!({ "text": "hi" }).as_object().unwrap().clone();
    assert!(
        !connectors
            .call(&session, id, "echo", arguments)
            .await
            .is_error
    );
    connectors.apps_settled().await;
    shown.try_recv().expect("the app was shown").card.id
}

fn app_call(instance: &str, method: &str, params: Value) -> Value {
    json!({ "instance_id": instance, "method": method, "params": params })
}

#[tokio::test]
async fn an_app_calls_its_connector_through_its_chats_running_session() {
    let fake = FakeMcp::new(Era::Modern);
    let (h, _) = connected_host().await;
    let (id, _server) = app_connector(&fake, &h).await;
    let (_sid, _rx) = h.live_session().await;
    let state = h
        .state
        .connection_manager
        .get_state(super::CONN)
        .await
        .unwrap();
    let conv = state.read().await.conversation_id.unwrap();
    let app = shown_in(&h, &id, conv).await;

    let saved = ok(
        &h,
        "connector.ui.call",
        app_call(
            &app,
            "tools/call",
            json!({ "name": "save", "arguments": { "text": "saved" } }),
        ),
    )
    .await;
    assert_eq!(saved["result"]["content"][0]["text"], "saved");
    let read = ok(
        &h,
        "connector.ui.call",
        app_call(&app, "resources/read", json!({ "uri": "ui://echo/shapes" })),
    )
    .await;
    assert_eq!(
        read["result"]["contents"],
        json!([{ "uri": "ui://echo/shapes", "mimeType": "application/json", "text": "[1]" }])
    );
    super::assert_no_internal_keys(&read);

    let (status, code) = h
        .err(
            "connector.ui.call",
            app_call(&app, "ui/open-link", json!({})),
        )
        .await;
    assert_eq!((status.as_u16(), code.as_str()), (400, "invalid_request"));
    // A paired device shows no app, so it makes no app's calls.
    let device = bearer_device(&h, "dev-1").await;
    let (status, body) = h
        .call_as(
            &device,
            "connector.ui.call",
            app_call(&app, "resources/read", json!({ "uri": "ui://echo/shapes" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
}

#[tokio::test]
async fn an_app_whose_chat_has_no_running_agent_cant_call() {
    let fake = FakeMcp::new(Era::Modern);
    let (h, _) = connected_host().await;
    let (id, _server) = app_connector(&fake, &h).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let app = shown_in(&h, &id, conv).await;

    let (status, code) = h
        .err(
            "connector.ui.call",
            app_call(
                &app,
                "tools/call",
                json!({ "name": "save", "arguments": {} }),
            ),
        )
        .await;
    assert_eq!((status.as_u16(), code.as_str()), (409, "session_not_live"));
    let (status, code) = h
        .err(
            "connector.ui.call",
            app_call("nope", "tools/call", json!({ "name": "save" })),
        )
        .await;
    assert_eq!((status.as_u16(), code.as_str()), (404, "not_found"));
}
