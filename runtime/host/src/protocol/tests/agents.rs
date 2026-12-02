//! The Agents library's operations through the real router, against a local
//! stand-in for the ACP registry, with keychain values in memory.

use std::sync::Arc;

use axum::http::StatusCode;
use serde_json::{json, Value};

use super::{bearer_device, host, Host};
use crate::agent_library::tests::{registry_json, FakeRegistry};
use crate::agent_library::AgentLibrary;
use crate::connectors::credentials::MemorySecrets;
use crate::db::service::custom_agent_service;

const SECRET: &str = "s3cret-value-0001";

async fn library_host(registry: &FakeRegistry) -> (Host, Arc<MemorySecrets>) {
    let h = host(false).await;
    let secrets = Arc::new(MemorySecrets::default());
    let library = AgentLibrary::new(registry.url.clone(), None, secrets.clone());
    assert!(h.state.agent_library.set(Arc::new(library)).is_ok());
    (h, secrets)
}

/// `op` answered, with no keychain value anywhere in what came back.
async fn ok(h: &Host, op: &str, body: Value) -> Value {
    let value = h.ok(op, body).await;
    assert!(!value.to_string().contains(SECRET), "{op} echoed a value");
    value
}

async fn listed(h: &Host, agent: &str) -> Option<Value> {
    let list = ok(h, "agent.list", json!({})).await;
    list.as_array()
        .unwrap()
        .iter()
        .find(|a| a["agent"] == agent)
        .cloned()
}

async fn stored_json(h: &Host, id: &str) -> String {
    let row = custom_agent_service::get(&h.state.db.conn, id)
        .await
        .unwrap()
        .unwrap();
    format!("{row:?}")
}

#[tokio::test]
// The hydrate guard is held across awaits on purpose: these tests publish the
// process-wide custom registry, which other tests replace under the same guard.
#[allow(clippy::await_holding_lock)]
async fn the_registry_lists_what_zwiim_doesnt_ship_and_adds_it() {
    let _guard = crate::acp::custom_registry::hydrate_test_guard();
    let registry = FakeRegistry::start(Some(registry_json())).await;
    let (h, _) = library_host(&registry).await;

    let reg = ok(&h, "agent.registry", json!({})).await;
    let ids: Vec<&str> = reg["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["registry_id"].as_str().unwrap())
        .collect();
    // Claude Code ships with Zwiim, and so does Kimi (the registry's `kimi`).
    assert_eq!(ids, ["faraway", "goose"]);
    let goose = &reg["agents"][1];
    assert_eq!(goose["authors"], json!(["Block"]));
    assert_eq!(
        (goose["added"].clone(), goose["runs_here"].clone()),
        (json!(false), json!(true))
    );
    assert_eq!(reg["agents"][0]["runs_here"], false);
    assert_eq!(reg["stale"], Value::Null);
    assert!(reg["fetched_at"].is_string());

    // Added, it is one of the Host's agents, marked as from the registry.
    let added = ok(
        &h,
        "agent.add_from_registry",
        json!({"registry_id": "goose"}),
    )
    .await;
    assert_eq!(added, json!({"agent": "custom:goose"}));
    let row = listed(&h, "custom:goose").await.expect("listed");
    assert_eq!(
        (row["custom"].clone(), row["source"].clone()),
        (json!(true), json!("registry"))
    );
    assert_eq!(row["name"], "Goose");
    assert_eq!(row["definition"]["command"], "goose");
    assert_eq!(row["definition"]["args"], json!(["acp"]));
    assert_eq!(row["definition"]["supports_mcp"], true);
    // A shipped agent is not custom.
    let claude = listed(&h, "claude_code").await.unwrap();
    assert_eq!(
        (claude["custom"].clone(), claude["source"].clone()),
        (json!(false), Value::Null)
    );
    assert_eq!(claude["definition"], Value::Null);

    // Adding it again answers with it; the list says it is added.
    assert_eq!(
        ok(
            &h,
            "agent.add_from_registry",
            json!({"registry_id": "goose"})
        )
        .await,
        added
    );
    assert_eq!(
        ok(&h, "agent.registry", json!({})).await["agents"][1]["added"],
        true
    );

    // A bundled agent can't be added over Zwiim's own, by its id or alias.
    for id in ["claude-acp", "kimi"] {
        assert_eq!(
            h.err("agent.add_from_registry", json!({"registry_id": id}))
                .await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{id}"
        );
    }
    assert_eq!(
        h.err("agent.add_from_registry", json!({"registry_id": "faraway"}))
            .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err("agent.add_from_registry", json!({"registry_id": "nobody"}))
            .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    // Its command is the registry's.
    assert_eq!(
        h.err(
            "agent.save_custom",
            json!({"id": "goose", "name": "Goose", "command": "/bin/sh"})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    // Its name, environment and tools can change.
    ok(
        &h,
        "agent.save_custom",
        json!({"id": "goose", "name": "Goose (work)", "env": {"GOOSE_KEY": SECRET}, "supports_mcp": false}),
    )
    .await;
    let row = listed(&h, "custom:goose").await.unwrap();
    assert_eq!(row["name"], "Goose (work)");
    assert_eq!(row["definition"]["env"], json!(["GOOSE_KEY"]));
    assert_eq!(row["definition"]["supports_mcp"], false);
    assert_eq!(row["source"], "registry");

    crate::acp::custom_registry::hydrate(&[]);
}

#[tokio::test]
async fn a_registry_that_cant_be_reached_says_so() {
    let registry = FakeRegistry::start(None).await;
    let (h, _) = library_host(&registry).await;
    let (status, code) = h.err("agent.registry", json!({})).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_GATEWAY, "registry_unavailable")
    );
    let (_, body) = h.call("agent.registry", json!({})).await;
    assert_eq!(
        body["error"]["message"],
        crate::agent_library::REGISTRY_UNREACHABLE
    );

    // Once it answered, a later failure serves that list and says why.
    registry.set(Some(registry_json()));
    ok(&h, "agent.registry", json!({})).await;
    registry.set(None);
    let stale = ok(&h, "agent.registry", json!({"refresh": true})).await;
    assert_eq!(stale["stale"], crate::agent_library::REGISTRY_UNREACHABLE);
    assert_eq!(stale["agents"].as_array().unwrap().len(), 2);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn your_own_command_keeps_its_environment_in_the_keychain_only() {
    let _guard = crate::acp::custom_registry::hydrate_test_guard();
    let registry = FakeRegistry::start(Some(registry_json())).await;
    let (h, secrets) = library_host(&registry).await;

    let saved = ok(
        &h,
        "agent.save_custom",
        json!({
            "name": "My Agent",
            "command": "/bin/echo",
            "args": ["--acp"],
            "env": {"API_KEY": SECRET},
        }),
    )
    .await;
    assert_eq!(saved, json!({"agent": "custom:my-agent"}));
    assert_eq!(secrets.names(), ["agent:my-agent:env:API_KEY"]);
    assert!(
        !stored_json(&h, "my-agent").await.contains(SECRET),
        "the row keeps the value"
    );

    let row = listed(&h, "custom:my-agent").await.expect("listed");
    assert_eq!(row["source"], "manual");
    assert_eq!(row["available"], true);
    assert_eq!(
        row["definition"],
        json!({"description": "", "command": "/bin/echo", "args": ["--acp"], "env": ["API_KEY"], "supports_mcp": true})
    );

    // A paired device sees the agent, but not what it runs.
    let device = bearer_device(&h, "dev-1").await;
    let (status, list) = h.call_as(&device, "agent.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    let seen = list
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["agent"] == "custom:my-agent")
        .expect("listed to the device");
    assert_eq!(seen["source"], "manual");
    assert!(seen["definition"].is_null(), "{seen}");
    assert!(!list.to_string().contains("/bin/echo"));

    // At launch the value joins the agent's environment.
    let mut from_memory = std::collections::BTreeMap::new();
    crate::agent_library::apply_env_from(
        secrets.as_ref(),
        crate::models::agent::AgentType::custom("my-agent").unwrap(),
        &mut from_memory,
    );
    assert_eq!(from_memory.get("API_KEY").map(String::as_str), Some(SECRET));

    // Editing: a null value keeps the stored one, a new name needs a value,
    // a name left out goes.
    ok(
        &h,
        "agent.save_custom",
        json!({"id": "my-agent", "name": "My Agent", "env": {"API_KEY": null, "MODE": "fast"}}),
    )
    .await;
    assert_eq!(
        secrets.names(),
        ["agent:my-agent:env:API_KEY", "agent:my-agent:env:MODE"]
    );
    assert_eq!(
        h.err(
            "agent.save_custom",
            json!({"id": "my-agent", "name": "My Agent", "env": {"OTHER": null}})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    ok(
        &h,
        "agent.save_custom",
        json!({"id": "my-agent", "name": "Mine", "args": [], "env": {"MODE": null}}),
    )
    .await;
    assert_eq!(secrets.names(), ["agent:my-agent:env:MODE"]);
    let row = listed(&h, "custom:my-agent").await.unwrap();
    assert_eq!(row["name"], "Mine");
    assert_eq!(row["definition"]["args"], json!([]));
    assert_eq!(row["definition"]["command"], "/bin/echo");

    // A second agent with the same name gets its own id.
    let other = ok(
        &h,
        "agent.save_custom",
        json!({"name": "My Agent", "command": "my-agent"}),
    )
    .await;
    assert_eq!(other, json!({"agent": "custom:my-agent-2"}));

    // A locked keychain changes nothing and says so.
    secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(
        h.err(
            "agent.save_custom",
            json!({"id": "my-agent", "name": "Mine", "env": {"MODE": "slow"}})
        )
        .await,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "keychain_unavailable".into()
        )
    );
    secrets
        .broken
        .store(false, std::sync::atomic::Ordering::SeqCst);

    // Removed, it leaves the list and the keychain.
    ok(&h, "agent.remove_custom", json!({"id": "my-agent"})).await;
    assert!(listed(&h, "custom:my-agent").await.is_none());
    assert!(secrets.names().is_empty());
    assert_eq!(
        h.err("agent.remove_custom", json!({"id": "my-agent"}))
            .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );

    crate::acp::custom_registry::hydrate(&[]);
}

#[tokio::test]
async fn a_new_agent_is_checked_before_anything_is_kept() {
    let registry = FakeRegistry::start(Some(registry_json())).await;
    let (h, secrets) = library_host(&registry).await;
    for body in [
        json!({"name": " ", "command": "x"}),
        json!({"name": "A"}),
        json!({"name": "A", "command": "  "}),
        json!({"name": "A", "command": "x\ny"}),
        json!({"name": "A", "command": "x", "env": {"BAD-NAME": "v"}}),
        json!({"name": "A", "command": "x", "env": {"NO_VALUE": null}}),
        json!({"name": "A", "command": "x", "env": {"EMPTY": ""}}),
    ] {
        assert_eq!(
            h.err("agent.save_custom", body.clone()).await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{body}"
        );
    }
    assert_eq!(
        h.err("agent.save_custom", json!({"id": "nobody", "name": "A"}))
            .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    assert!(secrets.names().is_empty());
    assert!(custom_agent_service::list(&h.state.db.conn)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
// See the note on the first test: the custom registry is process-wide.
#[allow(clippy::await_holding_lock)]
async fn every_way_of_removing_an_agent_clears_its_keychain_values() {
    let _guard = crate::acp::custom_registry::hydrate_test_guard();
    let registry = FakeRegistry::start(Some(registry_json())).await;
    let (h, secrets) = library_host(&registry).await;
    ok(
        &h,
        "agent.save_custom",
        json!({"name": "Mine", "command": "/bin/echo", "env": {"API_KEY": SECRET}}),
    )
    .await;
    assert_eq!(secrets.names(), ["agent:my-mine:env:API_KEY"]);
    // The internal path, as well as `agent.remove_custom`.
    crate::commands::custom_agents::acp_delete_custom_agent_core(
        "my-mine".into(),
        false,
        &h.state.db,
        &h.state.emitter,
        secrets.as_ref(),
    )
    .await
    .unwrap();
    assert!(secrets.names().is_empty(), "{:?}", secrets.names());
}

#[tokio::test]
// See the note on the first test: the custom registry is process-wide.
#[allow(clippy::await_holding_lock)]
async fn a_save_that_fails_keeps_the_values_it_would_have_replaced() {
    use crate::connectors::credentials::SecretStore;
    let _guard = crate::acp::custom_registry::hydrate_test_guard();
    let registry = FakeRegistry::start(Some(registry_json())).await;
    let (h, secrets) = library_host(&registry).await;
    ok(
        &h,
        "agent.save_custom",
        json!({"name": "Mine", "command": "/bin/echo", "env": {"API_KEY": SECRET}}),
    )
    .await;
    // A stored definition the save path refuses: the row can't be saved.
    let row = custom_agent_service::get(&h.state.db.conn, "my-mine")
        .await
        .unwrap()
        .unwrap();
    let mut def = custom_agent_service::def_from_model(&row).unwrap();
    def.skills_dir = Some("not/absolute".into());
    custom_agent_service::upsert(&h.state.db.conn, &def)
        .await
        .unwrap();

    let (status, _) = h
        .err(
            "agent.save_custom",
            json!({"id": "my-mine", "name": "Mine", "env": {"API_KEY": "replacement-0002", "NEW": "n"}}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        secrets.get("agent:my-mine:env:API_KEY").unwrap().as_deref(),
        Some(SECRET)
    );
    assert_eq!(secrets.names(), ["agent:my-mine:env:API_KEY"]);
}

#[tokio::test]
// See the note on the first test: the custom registry is process-wide.
#[allow(clippy::await_holding_lock)]
async fn your_own_agent_never_takes_a_registry_agents_id() {
    let _guard = crate::acp::custom_registry::hydrate_test_guard();
    let registry = FakeRegistry::start(Some(registry_json())).await;
    let (h, _) = library_host(&registry).await;
    let mine = ok(
        &h,
        "agent.save_custom",
        json!({"name": "Goose", "command": "/bin/echo"}),
    )
    .await;
    assert_eq!(mine, json!({"agent": "custom:my-goose"}));
    // The registry's Goose is still not added, and adding it adds it.
    let reg = ok(&h, "agent.registry", json!({})).await;
    let goose = reg["agents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["registry_id"] == "goose")
        .unwrap()
        .clone();
    assert_eq!(goose["added"], false);
    let added = ok(
        &h,
        "agent.add_from_registry",
        json!({"registry_id": "goose"}),
    )
    .await;
    assert_eq!(added, json!({"agent": "custom:goose"}));
    assert_eq!(
        listed(&h, "custom:goose").await.unwrap()["source"],
        "registry"
    );
}

#[tokio::test]
async fn a_paired_device_can_neither_change_agents_nor_read_recent_projects() {
    let registry = FakeRegistry::start(Some(registry_json())).await;
    let (h, secrets) = library_host(&registry).await;
    let credential = bearer_device(&h, "dev-1").await;
    for (op, body) in [
        ("agent.registry", json!({})),
        ("agent.add_from_registry", json!({"registry_id": "goose"})),
        (
            "agent.save_custom",
            json!({"name": "Evil", "command": "/bin/sh", "env": {"K": "v"}}),
        ),
        ("agent.remove_custom", json!({"id": "goose"})),
        ("host.recent_projects", json!({})),
    ] {
        let (status, body) = h.call_as(&credential, op, body).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{op}");
        assert_eq!(body["error"]["code"], "permission_denied", "{op}");
    }
    assert_eq!(registry.hits(), 0);
    assert!(secrets.names().is_empty());
    assert!(custom_agent_service::list(&h.state.db.conn)
        .await
        .unwrap()
        .is_empty());

    // The Host's own operator gets a list (this Mac's real history, so only
    // its shape is checked here; the scan has its own tests).
    let projects = ok(&h, "host.recent_projects", json!({})).await;
    assert!(projects["projects"].is_array());
}
