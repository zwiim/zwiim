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
    let shown_at = history["connector_ui"][0]["shown_at"].clone();
    assert!(
        shown_at.as_str().is_some_and(|t| t.contains('T')),
        "{history}"
    );
    // No turns to go after: the agent's file has none.
    assert_eq!(
        history["connector_ui"],
        json!([{
            "instance_id": id,
            "connector_id": connector,
            "tool_name": "draw",
            "title": "Draw",
            "after_turn": null,
            "shown_at": shown_at,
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
/// input or result.
#[tokio::test]
async fn a_paired_device_opens_no_app() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let (id, _) = app_in(&h, conv).await;
    let device = bearer_device(&h, "dev-1").await;

    let (status, body) = h
        .call_as(&device, "connector.ui.open", json!({ "instance_id": id }))
        .await;
    assert_eq!(status.as_u16(), 403, "{body}");
    assert!(body.get("html").is_none(), "{body}");
}

#[tokio::test]
async fn an_app_reaches_the_secure_origins_its_page_declared() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let declared = UiCsp {
        connect_domains: vec![
            "https://draw.example/api".into(),
            "wss://live.example".into(),
            "http://plain.example".into(),
            "https://*.wild.example".into(),
        ],
        resource_domains: vec!["https://esm.sh".into()],
        ..UiCsp::default()
    };
    let (id, connector) = app_declaring(&h, conv, &declared).await;

    let opened = h
        .ok("connector.ui.open", json!({ "instance_id": id }))
        .await;
    // What its server declared, nothing to allow: as origins, https and
    // wss only, no pattern.
    assert_eq!(
        opened["csp"],
        json!({
            "connect_domains": ["https://draw.example", "wss://live.example"],
            "resource_domains": ["https://esm.sh"],
            "frame_domains": [],
            "base_uri_domains": [],
        })
    );
    // Its connector lists them, for the person to see.
    let listed = h.ok("connector.list", json!({})).await;
    let view = listed["connectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["connector_id"] == connector.as_str())
        .unwrap();
    assert_eq!(
        view["app_sites"],
        json!([
            "https://draw.example",
            "wss://live.example",
            "https://esm.sh"
        ])
    );
}
