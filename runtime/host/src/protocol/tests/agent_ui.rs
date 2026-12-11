//! Agent UI surfaces in a chat, through the real router: a session's
//! history carries them, a desktop opens them, and they go with the session.

use serde_json::{json, Value};

use super::{bearer_device, host, session_id_of, Host};
use crate::db::test_helpers::seed_conversation;
use crate::models::agent::AgentType;

fn sip() -> Value {
    serde_json::from_str(include_str!("../../agent_ui/fixtures/sip.json")).unwrap()
}

/// Shows the SIP calculator in conversation `conversation`, as `show_ui` would.
async fn shown_in(h: &Host, conversation: i32) {
    let ack = h
        .state
        .agent_ui()
        .show(conversation, &sip())
        .await
        .to_json();
    assert_eq!(ack["shown"], true, "{ack}");
}

#[tokio::test]
async fn history_carries_the_surfaces_shown_in_the_session() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let history = h.ok("session.history", json!({ "session_id": sid })).await;
    assert_eq!(history["agent_ui"], json!([]));

    shown_in(&h, conv).await;
    let history = h.ok("session.history", json!({ "session_id": sid })).await;
    let cards = history["agent_ui"].as_array().unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0]["surface_id"], "sip");
    assert_eq!(cards[0]["title"], "SIP calculator");
    assert_eq!(cards[0]["version"], 1);
    assert_eq!(cards[0]["after_turn"], Value::Null);
    assert!(cards[0]["shown_at"]
        .as_str()
        .is_some_and(|t| t.contains('T')));
    super::assert_no_internal_keys(&history);
}

#[tokio::test]
async fn a_desktop_opens_a_surface_as_the_agent_last_set_it() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    shown_in(&h, conv).await;

    let opened = h
        .ok(
            "agent_ui.open",
            json!({ "session_id": sid, "surface_id": "sip" }),
        )
        .await;
    assert_eq!(opened["surface_id"], "sip");
    assert_eq!(opened["title"], "SIP calculator");
    assert_eq!(opened["version"], 1);
    assert_eq!(opened["data_model"]["monthly"], 10000);
    assert_eq!(opened["components"].as_array().unwrap().len(), 12);
}

#[tokio::test]
async fn another_sessions_surface_is_not_found() {
    let h = host(false).await;
    let mine = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let other = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    shown_in(&h, other).await;
    let sid = session_id_of(&h.state, mine).await;

    let (status, code) = h
        .err(
            "agent_ui.open",
            json!({ "session_id": sid, "surface_id": "sip" }),
        )
        .await;
    assert_eq!((status.as_u16(), code.as_str()), (404, "not_found"));
    let (status, code) = h
        .err(
            "agent_ui.action",
            json!({ "session_id": sid, "surface_id": "sip", "name": "explain", "context": {} }),
        )
        .await;
    assert_eq!((status.as_u16(), code.as_str()), (404, "not_found"));
}

#[tokio::test]
async fn deleting_a_session_deletes_its_surfaces() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    shown_in(&h, conv).await;

    h.ok("session.delete", json!({ "session_id": sid })).await;
    assert!(crate::agent_ui::store::open(&h.state.db.conn, conv, "sip")
        .await
        .unwrap()
        .is_none());
}

/// A paired device (the phone) reads a surface and clicks in one, as the
/// desktop does: the parts are data it draws itself, and a click is a
/// message it could send to the session anyway.
#[tokio::test]
async fn a_paired_device_opens_a_surface_and_clicks_in_it() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let conv = crate::session::resolve(&h.state.db.conn, &sid)
        .await
        .unwrap()
        .id;
    shown_in(&h, conv).await;
    let device = bearer_device(&h, "dev-1").await;

    let (status, body) = h
        .call_as(
            &device,
            "agent_ui.open",
            json!({ "session_id": sid, "surface_id": "sip" }),
        )
        .await;
    assert_eq!(status.as_u16(), 200, "{body}");
    assert_eq!(body["title"], "SIP calculator");
    let (status, body) = h
        .call_as(
            &device,
            "agent_ui.action",
            json!({ "session_id": sid, "surface_id": "sip", "name": "explain", "context": {} }),
        )
        .await;
    assert_eq!(status.as_u16(), 200, "{body}");
    assert!(matches!(
        rx.recv().await,
        Some(crate::acp::connection::ConnectionCommand::Prompt { .. })
    ));
}

/// A click reaches the agent as the person's message, with the surface's
/// values in a notice the transcript never shows.
#[tokio::test]
async fn a_click_reaches_the_agent_with_its_values_in_a_notice() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let conv = crate::session::resolve(&h.state.db.conn, &sid)
        .await
        .unwrap()
        .id;
    shown_in(&h, conv).await;

    h.ok(
        "agent_ui.action",
        json!({
            "session_id": sid, "surface_id": "sip", "name": "explain",
            "context": { "monthly": 20000 }, "user_message": "Explain these numbers",
        }),
    )
    .await;
    let Some(crate::acp::connection::ConnectionCommand::Prompt {
        blocks, notices, ..
    }) = rx.recv().await
    else {
        panic!("no prompt");
    };
    // The person's message is the label alone; the values go as a notice.
    assert!(
        matches!(&blocks[..], [crate::acp::types::PromptInputBlock::Text { text }] if text == "Explain these numbers"),
        "{blocks:?}"
    );
    assert_eq!(notices.len(), 1, "{notices:?}");
    assert!(notices[0].contains("\"monthly\":20000"), "{notices:?}");
    assert!(notices[0].contains("`sip`"), "{notices:?}");
}
