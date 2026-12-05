use sea_orm::{EntityTrait, PaginatorTrait};
use serde_json::{json, Map, Value};

use super::{
    allowable, allowed_csp, cards, open, record, remove_for_conversation, NewInstance, UiError,
    MAX_BYTES,
};
use crate::connectors::definition::{from_user, UserAuth, UserConnector};
use crate::connectors::egress::NetworkClass;
use crate::connectors::executions::{receive, NewCall};
use crate::connectors::store::{
    create_connector, discard_definition, save_definition, CredentialStore,
};
use crate::connectors::upstream::UiCsp;
use crate::db::test_helpers::{fresh_in_memory_db, seed_conversation, seed_folder};
use crate::db::AppDatabase;
use crate::models::agent::AgentType;

const HTML: &str = "<html><body>draw</body></html>";

struct Setup {
    db: AppDatabase,
    definition_id: String,
    connector_id: String,
    conversation_id: i32,
}

async fn setup() -> Setup {
    let db = fresh_in_memory_db().await;
    let def = from_user(
        UserConnector {
            name: "Excalidraw".into(),
            url: "https://mcp.excalidraw.com/mcp".into(),
            auth: UserAuth::Bearer,
            network: NetworkClass::Public,
        },
        chrono::Utc::now(),
    )
    .unwrap();
    save_definition(&db.conn, &def).await.unwrap();
    let connector_id = create_connector(&db.conn, &def.id, "Draw", CredentialStore::Keychain)
        .await
        .unwrap()
        .id;
    let folder = seed_folder(&db, "/tmp/draw").await;
    let conversation_id = seed_conversation(&db, folder, AgentType::ClaudeCode).await;
    Setup {
        db,
        definition_id: def.id,
        connector_id,
        conversation_id,
    }
}

fn args(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => unreachable!(),
    }
}

/// Records one app shown in the setup's conversation.
async fn shown(s: &Setup, input: &Map<String, Value>, html: &str) -> Result<String, UiError> {
    shown_in(s, s.conversation_id, input, html).await
}

/// Records one app shown for a call of `create_view` with `input`.
async fn shown_in(
    s: &Setup,
    conversation_id: i32,
    input: &Map<String, Value>,
    html: &str,
) -> Result<String, UiError> {
    let execution = receive(
        &s.db.conn,
        NewCall {
            connector_id: &s.connector_id,
            session_id: None,
            tool_name: "create_view",
            schema_hash: None,
            arguments: input,
        },
    )
    .await
    .unwrap();
    record(
        &s.db.conn,
        NewInstance {
            conversation_id,
            connector_id: &s.connector_id,
            execution_id: &execution.id,
            tool_name: "create_view",
            title: Some("Create view"),
            resource_uri: "ui://excalidraw/view",
            html,
            input,
            result: &json!({ "content": [{ "type": "text", "text": "drawn" }] }),
            csp: &UiCsp {
                connect_domains: vec!["https://api.draw.example".into()],
                ..UiCsp::default()
            },
        },
    )
    .await
    .map(|card| card.id)
}

#[tokio::test]
async fn an_app_reopens_with_what_it_was_shown() {
    let s = setup().await;
    let input = args(json!({ "elements": [{ "type": "rectangle" }] }));
    let id = shown(&s, &input, HTML).await.unwrap();

    let listed = cards(&s.db.conn, s.conversation_id).await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, id);
    assert_eq!(listed[0].tool_name, "create_view");
    assert_eq!(listed[0].title.as_deref(), Some("Create view"));

    let opened = open(&s.db.conn, &id).await.unwrap().expect("stored");
    assert_eq!(opened.html, HTML);
    assert_eq!(opened.resource_uri, "ui://excalidraw/view");
    assert_eq!(
        opened.input,
        json!({ "elements": [{ "type": "rectangle" }] })
    );
    assert_eq!(
        opened.result,
        json!({ "content": [{ "type": "text", "text": "drawn" }] })
    );
    assert_eq!(opened.csp.connect_domains, ["https://api.draw.example"]);
}

#[tokio::test]
async fn two_identical_calls_are_two_apps_in_order() {
    let s = setup().await;
    let input = args(json!({ "elements": [] }));
    let first = shown(&s, &input, HTML).await.unwrap();
    let second = shown(&s, &input, HTML).await.unwrap();

    let ids: Vec<String> = cards(&s.db.conn, s.conversation_id)
        .await
        .unwrap()
        .into_iter()
        .map(|card| card.id)
        .collect();
    assert_eq!(ids, [first, second]);
}

#[tokio::test]
async fn an_app_too_large_to_keep_is_not_kept() {
    let s = setup().await;
    let big = "x".repeat(MAX_BYTES + 1);
    let input = args(json!({ "elements": big }));
    assert!(matches!(
        shown(&s, &input, HTML).await,
        Err(UiError::TooLarge)
    ));
    let huge_html = "x".repeat(MAX_BYTES + 1);
    assert!(matches!(
        shown(&s, &args(json!({})), &huge_html).await,
        Err(UiError::TooLarge)
    ));
    assert!(cards(&s.db.conn, s.conversation_id)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn apps_go_with_their_conversation() {
    let s = setup().await;
    let id = shown(&s, &args(json!({})), HTML).await.unwrap();
    assert_eq!(
        remove_for_conversation(&s.db.conn, s.conversation_id)
            .await
            .unwrap(),
        1
    );
    assert!(cards(&s.db.conn, s.conversation_id)
        .await
        .unwrap()
        .is_empty());
    assert!(open(&s.db.conn, &id).await.unwrap().is_none());
    // The app's HTML went with its last app.
    let left = crate::db::entities::connector_ui_resource::Entity::find()
        .count(&s.db.conn)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn html_shared_by_two_apps_stays_while_one_is_left() {
    let s = setup().await;
    let folder = seed_folder(&s.db, "/tmp/other").await;
    let other = seed_conversation(&s.db, folder, AgentType::ClaudeCode).await;
    shown(&s, &args(json!({})), HTML).await.unwrap();
    let kept = shown_in(&s, other, &args(json!({})), HTML).await.unwrap();

    remove_for_conversation(&s.db.conn, s.conversation_id)
        .await
        .unwrap();
    assert_eq!(
        open(&s.db.conn, &kept).await.unwrap().expect("kept").html,
        HTML
    );
}

#[tokio::test]
async fn apps_go_with_their_connector() {
    let s = setup().await;
    shown(&s, &args(json!({})), HTML).await.unwrap();
    discard_definition(&s.db.conn, &s.definition_id)
        .await
        .unwrap();
    assert!(cards(&s.db.conn, s.conversation_id)
        .await
        .unwrap()
        .is_empty());
}

mod placement {
    use chrono::{DateTime, Duration, Utc};

    use super::super::{after_turns, UiCard};

    fn at(minute: i64) -> DateTime<Utc> {
        DateTime::<Utc>::from_timestamp(1_800_000_000, 0).unwrap() + Duration::minutes(minute)
    }

    fn card(minute: i64) -> UiCard {
        UiCard {
            id: format!("app-{minute}"),
            connector_id: "c1".into(),
            tool_name: "draw".into(),
            title: None,
            created_at: at(minute),
        }
    }

    #[test]
    fn an_app_goes_after_the_turn_it_was_shown_in() {
        let turns = [("turn-0", at(0)), ("turn-1", at(1)), ("turn-2", at(5))];
        // Shown while turn-1 ran, after it started and before turn-2.
        assert_eq!(
            after_turns(&turns, &[card(2)]),
            [Some("turn-1".to_string())]
        );
        // Shown in the last turn.
        assert_eq!(
            after_turns(&turns, &[card(6)]),
            [Some("turn-2".to_string())]
        );
        // Shown the moment a turn started.
        assert_eq!(
            after_turns(&turns, &[card(1)]),
            [Some("turn-1".to_string())]
        );
    }

    #[test]
    fn an_app_older_than_every_turn_goes_first() {
        let turns = [("turn-0", at(3))];
        assert_eq!(after_turns(&turns, &[card(1)]), [None]);
        // With no turns at all (the agent's file is gone), apps still show.
        assert_eq!(after_turns(&[], &[card(1), card(2)]), [None, None]);
    }
}

#[test]
fn an_app_reaches_only_the_declared_domains_its_connector_may() {
    let declared = UiCsp {
        connect_domains: vec![
            "https://api.draw.example/v1".into(),
            "https://API.draw.example".into(),
            "https://other.example".into(),
            "https://*.draw.example".into(),
            "not a url".into(),
        ],
        resource_domains: vec!["https://cdn.example".into()],
        frame_domains: vec![],
        base_uri_domains: vec!["https://draw.example".into()],
    };
    let origins = [
        "https://api.draw.example".to_string(),
        "https://cdn.example".to_string(),
    ];
    let csp = allowed_csp(&declared, &origins);
    assert_eq!(csp.connect_domains, ["https://api.draw.example"]);
    assert_eq!(csp.resource_domains, ["https://cdn.example"]);
    assert!(csp.frame_domains.is_empty());
    // Declared, but not an origin the connector may reach.
    assert!(csp.base_uri_domains.is_empty());
}

#[test]
fn only_a_declared_origin_not_yet_reachable_can_be_allowed() {
    let declared = UiCsp {
        resource_domains: vec![
            "https://cdn.example".into(),
            "https://*.wild.example".into(),
        ],
        connect_domains: vec!["wss://live.example".into()],
        ..UiCsp::default()
    };
    let origins = ["https://api.example".to_string()];
    // A websocket is allowed as its https origin.
    assert_eq!(
        allowable(&declared, &origins, "wss://live.example/socket").as_deref(),
        Some("https://live.example")
    );
    assert_eq!(
        allowable(&declared, &origins, "https://cdn.example/a.js").as_deref(),
        Some("https://cdn.example")
    );
    assert_eq!(
        allowable(&declared, &origins, "https://a.wild.example/"),
        None
    );
    assert_eq!(
        allowable(&declared, &origins, "https://other.example/"),
        None
    );
    assert_eq!(allowable(&declared, &origins, "inline"), None);
    let reachable = ["https://cdn.example".to_string()];
    assert_eq!(
        allowable(&declared, &reachable, "https://cdn.example/a.js"),
        None
    );
}
