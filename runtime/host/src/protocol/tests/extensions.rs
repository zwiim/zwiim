//! `extensions.*` through the real router.

use axum::http::StatusCode;
use serde_json::{json, Value};

use super::{host, Host};
use crate::extensions::tests::seed;

const ID: &str = "javascript-snippets";

fn row(list: &Value) -> &Value {
    let all = list["extensions"].as_array().unwrap();
    all.iter().find(|e| e["extension_id"] == ID).unwrap()
}

async fn with_one_added() -> Host {
    let h = host(false).await;
    seed(&h.state.data_dir, ID).await;
    h
}

#[tokio::test]
async fn the_list_says_what_each_extension_is_and_how_it_stands() {
    let h = host(false).await;
    let list = h.ok("extensions.list", json!({})).await;
    let e = row(&list);
    assert_eq!(e["state"], "available");
    assert_eq!(e["busy"], false);
    assert_eq!(e["kind"], "snippets");
    assert_eq!(e["name"], "JavaScript snippets");
    assert_eq!(e["version"], "1.8.0");
    assert_eq!(e["update"], Value::Null);
    assert_eq!(
        e["page"],
        "https://open-vsx.org/extension/xabikos/JavaScriptSnippets"
    );
}

#[tokio::test]
async fn one_that_is_on_gives_its_snippets_until_it_is_turned_off_or_removed() {
    let h = with_one_added().await;
    let packs = h.ok("extensions.snippets", json!({})).await;
    assert_eq!(
        packs["packs"],
        json!([{ "extension_id": ID, "name": "JavaScript snippets", "snippets": [{
            "prefixes": ["imp"],
            "body": "import $2 from '$1'\n$0",
            "description": "Import a module",
            "languages": ["javascript", "typescript"],
        }] }])
    );

    let list = h
        .ok("extensions.set", json!({ "extension_id": ID, "on": false }))
        .await;
    assert_eq!(row(&list)["state"], "off");
    assert_eq!(
        h.ok("extensions.snippets", json!({})).await["packs"],
        json!([])
    );

    h.ok("extensions.set", json!({ "extension_id": ID, "on": true }))
        .await;
    let list = h
        .ok("extensions.remove", json!({ "extension_id": ID }))
        .await;
    assert_eq!(row(&list)["state"], "available");
    assert_eq!(
        h.ok("extensions.snippets", json!({})).await["packs"],
        json!([])
    );
}

#[tokio::test]
async fn only_what_is_in_the_list_can_be_added() {
    let h = host(false).await;
    for op in ["extensions.add", "extensions.remove"] {
        let (status, code) = h.err(op, json!({ "extension_id": "../secrets" })).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::NOT_FOUND, "not_found"),
            "{op}"
        );
    }
    let (_, code) = h
        .err(
            "extensions.add",
            json!({ "extension_id": ID, "url": "https://example.com" }),
        )
        .await;
    assert_eq!(code, "invalid_request");
}

#[tokio::test]
async fn a_file_is_formatted_only_inside_its_workspace_and_by_one_that_is_on() {
    let h = host(false).await;
    let ask = |path: &str| {
        json!({
            "workspace_id": h.workspace_id, "path": path,
            "language": "typescript", "text": "a",
        })
    };
    for path in ["", "../a.ts", "/etc/hosts", "a/../../b.ts"] {
        let (_, code) = h.err("extensions.format", ask(path)).await;
        assert_eq!(code, "invalid_request", "{path}");
    }
    let (status, code) = h.err("extensions.format", ask("a.ts")).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "no_formatter")
    );
}
