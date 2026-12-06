use serde_json::{json, Value};

use super::*;
use crate::db::test_helpers::{fresh_in_memory_db, seed_conversation, seed_folder};
use crate::models::agent::AgentType;

fn sip() -> Value {
    serde_json::from_str(include_str!("../fixtures/sip.json")).unwrap()
}

async fn setup() -> (AgentUi, i32) {
    let db = fresh_in_memory_db().await;
    let folder = seed_folder(&db, "/tmp/a").await;
    let id = seed_conversation(&db, folder, AgentType::ClaudeCode).await;
    (AgentUi::new(db.conn.clone()), id)
}

#[tokio::test]
async fn a_valid_call_is_kept_and_published() {
    let (ui, id) = setup().await;
    let mut changes = ui.subscribe();
    let ack = ui.show(id, &sip()).await;
    assert_eq!(ack.to_json(), json!({ "shown": true, "surface_id": "sip" }));
    let change = changes.try_recv().unwrap();
    assert_eq!(change.conversation_id, id);
    assert_eq!(change.applied.change, "shown");
    assert_eq!(change.applied.version, 1);
}

#[tokio::test]
async fn an_invalid_call_answers_its_errors_and_shows_nothing() {
    let (ui, id) = setup().await;
    let mut changes = ui.subscribe();
    let mut args = sip();
    args["messages"][0]["version"] = json!("0.8");
    let ack = ui.show(id, &args).await.to_json();
    assert_eq!(ack["shown"], false);
    assert_eq!(ack["errors"][0]["error"]["path"], "/messages/0/version");
    assert!(changes.try_recv().is_err());
}

#[tokio::test]
async fn an_update_publishes_its_messages() {
    let (ui, id) = setup().await;
    ui.show(id, &sip()).await;
    let mut changes = ui.subscribe();
    let update = json!({ "title": "SIP calculator", "messages": [
        { "version": "1.0", "updateDataModel": { "surfaceId": "sip", "path": "/rate", "value": 15 } }
    ]});
    ui.show(id, &update).await;
    let change = changes.try_recv().unwrap();
    assert_eq!(change.applied.change, "updated");
    assert_eq!(change.applied.version, 2);
    assert_eq!(change.applied.messages.unwrap()[0], update["messages"][0]);
}

#[tokio::test]
async fn one_too_many_surfaces_is_a_validation_error() {
    let (ui, id) = setup().await;
    for n in 0..store::MAX_SURFACES {
        let mut args = sip();
        args["messages"][0]["createSurface"]["surfaceId"] = json!(format!("s{n}"));
        ui.show(id, &args).await;
    }
    let ack = ui.show(id, &sip()).await.to_json();
    assert_eq!(ack["shown"], false);
    assert_eq!(ack["errors"][0]["error"]["code"], "VALIDATION_FAILED");
}

#[test]
fn a_click_shows_its_label_and_tells_the_agent_the_values() {
    let context = json!({ "monthly": 20000, "rate": 12, "years": 10 });
    let follow_up = action_follow_up(
        "Explain these numbers",
        "SIP calculator",
        "sip",
        "explain",
        &context,
    );
    assert_eq!(follow_up.text, "Explain these numbers");
    let mut sent: String = std::iter::once(follow_up.text.clone())
        .chain(follow_up.rest.iter().filter_map(|b| match b {
            PromptInputBlock::Text { text } => Some(text.clone()),
            _ => None,
        }))
        .collect::<Vec<_>>()
        .join("\n\n");
    assert!(sent.contains("\"monthly\":20000"), "{sent}");
    assert!(sent.contains("`sip`"), "{sent}");
    assert!(crate::harness::strip_notices(&mut sent));
    assert_eq!(sent.trim(), "Explain these numbers");
}
