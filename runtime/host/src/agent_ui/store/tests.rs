use std::collections::HashMap;

use serde_json::{json, Value};

use super::*;
use crate::agent_ui::validate::validate;
use crate::db::test_helpers::{fresh_in_memory_db, seed_conversation, seed_folder};
use crate::db::AppDatabase;
use crate::models::agent::AgentType;

fn sip() -> Value {
    serde_json::from_str(include_str!("../fixtures/sip.json")).unwrap()
}

async fn chat(db: &AppDatabase, dir: &str) -> i32 {
    let folder = seed_folder(db, dir).await;
    seed_conversation(db, folder, AgentType::ClaudeCode).await
}

/// Validates `args` against conversation `id`'s kept surfaces and keeps them.
async fn show(db: &AppDatabase, id: i32, args: &Value) -> Result<Vec<Applied>, StoreError> {
    let existing = components_by_surface(&db.conn, id).await.unwrap();
    let changes = validate(args, &existing).expect("valid");
    apply(&db.conn, id, args["title"].as_str().unwrap(), changes).await
}

fn set_rate(value: i64) -> Value {
    json!({ "title": "SIP calculator", "messages": [
        { "version": "1.0", "updateDataModel": { "surfaceId": "sip", "path": "/rate", "value": value } }
    ]})
}

#[tokio::test]
async fn a_shown_surface_opens_as_it_was_shown() {
    let db = fresh_in_memory_db().await;
    let id = chat(&db, "/tmp/a").await;
    let applied = show(&db, id, &sip()).await.unwrap();
    assert_eq!(applied.len(), 1);
    assert_eq!(applied[0].change, "shown");
    assert_eq!(applied[0].version, 1);
    assert_eq!(applied[0].title, "SIP calculator");

    let opened = open(&db.conn, id, "sip").await.unwrap().unwrap();
    assert_eq!(opened.version, 1);
    assert_eq!(opened.title, "SIP calculator");
    assert_eq!(opened.data_model["monthly"], 10000);
    assert_eq!(opened.components.as_array().unwrap().len(), 12);

    let cards = cards(&db.conn, id).await.unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].surface_id, "sip");
}

#[tokio::test]
async fn an_update_changes_only_its_path_and_counts_a_version() {
    let db = fresh_in_memory_db().await;
    let id = chat(&db, "/tmp/a").await;
    show(&db, id, &sip()).await.unwrap();
    let applied = show(&db, id, &set_rate(15)).await.unwrap();
    assert_eq!(applied[0].change, "updated");
    assert_eq!(applied[0].version, 2);
    assert_eq!(
        applied[0].messages.as_ref().unwrap()[0]["updateDataModel"]["value"],
        15
    );

    let opened = open(&db.conn, id, "sip").await.unwrap().unwrap();
    assert_eq!(opened.version, 2);
    assert_eq!(opened.data_model["rate"], 15);
    assert_eq!(opened.data_model["monthly"], 10000);
}

#[tokio::test]
async fn updated_components_replace_only_their_ids() {
    let db = fresh_in_memory_db().await;
    let id = chat(&db, "/tmp/a").await;
    show(&db, id, &sip()).await.unwrap();
    let args = json!({ "title": "SIP calculator", "messages": [
        { "version": "1.0", "updateComponents": { "surfaceId": "sip", "components": [
            { "id": "intro", "component": "Text", "text": "Plan your SIP." }
        ]}}
    ]});
    show(&db, id, &args).await.unwrap();
    let opened = open(&db.conn, id, "sip").await.unwrap().unwrap();
    let components = opened.components.as_array().unwrap();
    assert_eq!(components.len(), 12);
    let intro = components.iter().find(|c| c["id"] == "intro").unwrap();
    assert_eq!(intro["text"], "Plan your SIP.");
}

#[tokio::test]
async fn a_deleted_surface_is_gone() {
    let db = fresh_in_memory_db().await;
    let id = chat(&db, "/tmp/a").await;
    show(&db, id, &sip()).await.unwrap();
    let args = json!({ "title": "SIP calculator", "messages": [
        { "version": "1.0", "deleteSurface": { "surfaceId": "sip" } }
    ]});
    let applied = show(&db, id, &args).await.unwrap();
    assert_eq!(applied[0].change, "deleted");
    assert!(open(&db.conn, id, "sip").await.unwrap().is_none());
    assert!(cards(&db.conn, id).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_chat_keeps_at_most_20_surfaces() {
    let db = fresh_in_memory_db().await;
    let id = chat(&db, "/tmp/a").await;
    for n in 0..MAX_SURFACES {
        let mut args = sip();
        args["messages"][0]["createSurface"]["surfaceId"] = json!(format!("s{n}"));
        show(&db, id, &args).await.unwrap();
    }
    let mut args = sip();
    args["messages"][0]["createSurface"]["surfaceId"] = json!("one-more");
    assert!(matches!(
        show(&db, id, &args).await,
        Err(StoreError::TooMany)
    ));
    assert!(open(&db.conn, id, "one-more").await.unwrap().is_none());
}

#[tokio::test]
async fn the_same_surface_id_in_two_chats_is_two_surfaces() {
    let db = fresh_in_memory_db().await;
    let first = chat(&db, "/tmp/a").await;
    let second = chat(&db, "/tmp/b").await;
    show(&db, first, &sip()).await.unwrap();
    show(&db, second, &sip()).await.unwrap();
    show(&db, second, &set_rate(20)).await.unwrap();
    assert_eq!(
        open(&db.conn, first, "sip")
            .await
            .unwrap()
            .unwrap()
            .data_model["rate"],
        12
    );
    let kept: HashMap<String, Value> = components_by_surface(&db.conn, first).await.unwrap();
    assert_eq!(kept.len(), 1);
}

#[tokio::test]
async fn deleting_a_chat_removes_its_surfaces() {
    let db = fresh_in_memory_db().await;
    let id = chat(&db, "/tmp/a").await;
    show(&db, id, &sip()).await.unwrap();
    assert_eq!(remove_for_conversation(&db.conn, id).await.unwrap(), 1);
    assert!(open(&db.conn, id, "sip").await.unwrap().is_none());
}

#[tokio::test]
async fn nothing_is_kept_when_one_change_fails() {
    let db = fresh_in_memory_db().await;
    let id = chat(&db, "/tmp/a").await;
    for n in 0..MAX_SURFACES - 1 {
        let mut args = sip();
        args["messages"][0]["createSurface"]["surfaceId"] = json!(format!("s{n}"));
        show(&db, id, &args).await.unwrap();
    }
    // Two new surfaces in one call: the second is one too many, so neither stays.
    let mut a = sip();
    a["messages"][0]["createSurface"]["surfaceId"] = json!("x");
    let mut b = a["messages"][0].clone();
    b["createSurface"]["surfaceId"] = json!("y");
    a["messages"].as_array_mut().unwrap().push(b);
    let changes = validate(&a, &HashMap::new()).unwrap();
    assert!(matches!(
        apply(&db.conn, id, "two", changes).await,
        Err(StoreError::TooMany)
    ));
    assert!(open(&db.conn, id, "x").await.unwrap().is_none());
}
