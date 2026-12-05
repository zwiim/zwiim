//! MCP Apps shown in a chat, through the real router: a session's history
//! carries them, and they go with the session.

use serde_json::{json, Map};

use super::{bearer_device, host, session_id_of, Host};
use crate::connectors::definition::{from_user, UserAuth, UserConnector};
use crate::connectors::egress::NetworkClass;
use crate::connectors::executions::{receive, NewCall};
use crate::connectors::store::{create_connector, save_definition, CredentialStore};
use crate::connectors::ui::{self, NewInstance};
use crate::connectors::upstream::UiCsp;
use crate::db::test_helpers::seed_conversation;
use crate::models::agent::AgentType;

/// Keeps an app shown in conversation `conversation`, as a call would.
async fn app_in(h: &Host, conversation: i32) -> (String, String) {
    app_declaring(h, conversation, &UiCsp::default()).await
}

/// The same, for an app whose page declared `csp`.
async fn app_declaring(h: &Host, conversation: i32, csp: &UiCsp) -> (String, String) {
    let conn = &h.state.db.conn;
    let def = from_user(
        UserConnector {
            name: "Draw".into(),
            url: "https://draw.example/mcp".into(),
            auth: UserAuth::Bearer,
            network: NetworkClass::Public,
        },
        chrono::Utc::now(),
    )
    .unwrap();
    save_definition(conn, &def).await.unwrap();
    let connector = create_connector(conn, &def.id, "Work", CredentialStore::Keychain)
        .await
        .unwrap()
        .id;
    let input = Map::new();
    let execution = receive(
        conn,
        NewCall {
            connector_id: &connector,
            session_id: None,
            tool_name: "draw",
            schema_hash: None,
            arguments: &input,
        },
    )
    .await
    .unwrap();
    let card = ui::record(
        conn,
        NewInstance {
            conversation_id: conversation,
            connector_id: &connector,
            execution_id: &execution.id,
            tool_name: "draw",
            title: Some("Draw"),
            resource_uri: "ui://draw/app",
            html: "<html></html>",
            input: &input,
            result: &json!({ "content": [] }),
            csp,
        },
    )
    .await
    .unwrap();
    (card.id, connector)
}

#[tokio::test]
async fn history_carries_the_apps_shown_in_the_session() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let history = h.ok("session.history", json!({ "session_id": sid })).await;
    assert_eq!(history["connector_ui"], json!([]));

    let (id, connector) = app_in(&h, conv).await;
    let history = h.ok("session.history", json!({ "session_id": sid })).await;
    // No turns to go after: the agent's file has none.
    assert_eq!(
        history["connector_ui"],
        json!([{
            "instance_id": id,
            "connector_id": connector,
            "tool_name": "draw",
            "title": "Draw",
            "after_turn": null,
        }])
    );
    super::assert_no_internal_keys(&history);
}

#[tokio::test]
async fn deleting_a_session_deletes_its_apps() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let (id, _) = app_in(&h, conv).await;

    h.ok("session.delete", json!({ "session_id": sid })).await;
    assert!(ui::open(&h.state.db.conn, &id).await.unwrap().is_none());
}

#[tokio::test]
async fn an_app_that_is_gone_is_not_found() {
    let h = host(false).await;
    let (status, code) = h
        .err("connector.ui.open", json!({ "instance_id": "nope" }))
        .await;
    assert_eq!((status.as_u16(), code.as_str()), (404, "not_found"));
}

/// Apps show on the Host's computer: a paired device gets no app's page,
/// input or result, and reports nothing for one.
#[tokio::test]
async fn a_paired_device_neither_opens_an_app_nor_reports_for_it() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let (id, _) = app_in(&h, conv).await;
    let device = bearer_device(&h, "dev-1").await;

    for (op, body) in [
        ("connector.ui.open", json!({ "instance_id": id })),
        (
            "connector.ui.blocked",
            json!({ "instance_id": id, "origin": "https://cdn.example" }),
        ),
    ] {
        let (status, body) = h.call_as(&device, op, body).await;
        assert_eq!(status.as_u16(), 403, "{op}: {body}");
        assert!(body.get("html").is_none(), "{op}: {body}");
    }
}

#[tokio::test]
async fn an_app_reaches_the_declared_domains_its_connector_may() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let declared = UiCsp {
        connect_domains: vec![
            "https://draw.example".into(),
            "https://tracker.example".into(),
        ],
        resource_domains: vec!["https://cdn.example".into()],
        ..UiCsp::default()
    };
    let (id, connector) = app_declaring(&h, conv, &declared).await;

    let opened = h
        .ok("connector.ui.open", json!({ "instance_id": id }))
        .await;
    // Its connector's own origin, declared; the rest not allowed yet.
    assert_eq!(
        opened["csp"],
        json!({
            "connect_domains": ["https://draw.example"],
            "resource_domains": [],
            "frame_domains": [],
            "base_uri_domains": [],
        })
    );

    crate::connectors::store::allow_endpoint(&h.state.db.conn, &connector, "https://cdn.example")
        .await
        .unwrap();
    let opened = h
        .ok("connector.ui.open", json!({ "instance_id": id }))
        .await;
    assert_eq!(
        opened["csp"]["resource_domains"],
        json!(["https://cdn.example"])
    );
    assert_eq!(
        opened["csp"]["connect_domains"],
        json!(["https://draw.example"])
    );
}

#[tokio::test]
async fn a_declared_origin_an_app_was_refused_waits_to_be_allowed() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let declared = UiCsp {
        resource_domains: vec!["https://cdn.example".into()],
        connect_domains: vec![
            "https://draw.example".into(),
            "wss://live.example".into(),
            "http://plain.example".into(),
        ],
        ..UiCsp::default()
    };
    let (id, connector) = app_declaring(&h, conv, &declared).await;
    let blocked = |origin: &'static str| {
        h.ok(
            "connector.ui.blocked",
            json!({ "instance_id": id, "origin": origin }),
        )
    };

    assert_eq!(blocked("https://cdn.example/lib.js").await, json!({}));
    // Undeclared, or the connector's own and so already reachable: dropped.
    blocked("https://tracker.example/").await;
    blocked("https://draw.example/api").await;
    // A websocket is allowed as its https origin; a public http one can
    // never be allowed, so it isn't offered.
    blocked("wss://live.example/socket").await;
    blocked("http://plain.example/").await;

    let hosts = crate::connectors::store::blocked_hosts(&h.state.db.conn, &connector)
        .await
        .unwrap();
    let mut origins: Vec<_> = hosts.iter().map(|b| b.origin.as_str()).collect();
    origins.sort();
    assert_eq!(origins, ["https://cdn.example", "https://live.example"]);

    // Allowed, the app reaches it over its websocket.
    h.ok(
        "connector.endpoint.allow",
        json!({ "connector_id": connector, "origin": "https://live.example" }),
    )
    .await;
    let opened = h
        .ok("connector.ui.open", json!({ "instance_id": id }))
        .await;
    assert_eq!(
        opened["csp"]["connect_domains"],
        json!(["https://draw.example", "wss://live.example"])
    );

    let (status, code) = h
        .err(
            "connector.ui.blocked",
            json!({ "instance_id": "nope", "origin": "https://cdn.example" }),
        )
        .await;
    assert_eq!((status.as_u16(), code.as_str()), (404, "not_found"));
}
