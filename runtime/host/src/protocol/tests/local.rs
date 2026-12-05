//! Local connectors through the real router: packages looked up and pinned by
//! the Host, folders and hosts the user approves, the runtimes they run on.
//! The registries are a stand-in and no server is started.

use std::ffi::OsString;
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use serde_json::{json, Value};

use super::{bearer_device, event_is, host, Host};
use crate::connectors::credentials::MemorySecrets;
use crate::connectors::definition::Package;
use crate::connectors::egress::SystemResolver;
use crate::connectors::local::package::{PackageError, PackageKind, Resolved};
use crate::connectors::local::{LocalHost, Runtimes};
use crate::connectors::runtime::{Connectors, McpFactory};
use crate::connectors::store;

fn pin(name: &str, version: &str) -> Resolved {
    use base64::Engine;
    Resolved {
        package: Package::Npm {
            name: name.into(),
            version: version.into(),
            integrity: format!(
                "sha512-{}",
                base64::engine::general_purpose::STANDARD.encode([9u8; 64])
            ),
        },
        bins: vec!["notes-mcp".into(), "notes-admin".into()],
        description: Some("Keeps notes".into()),
    }
}

/// A `node` that says it is new enough, on a `PATH` of its own.
fn node_on_path() -> (tempfile::TempDir, OsString) {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let script = bin.join("node");
    std::fs::write(&script, "#!/bin/sh\necho v24.6.0\n").unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    (dir, std::env::join_paths([bin]).unwrap())
}

struct Rig {
    h: Host,
    local: Arc<LocalHost>,
    secrets: Arc<MemorySecrets>,
    _base: tempfile::TempDir,
}

/// A Host whose local connectors look for runtimes in `runtimes`.
async fn rig_over(http: bool, runtimes: impl FnOnce(&std::path::Path) -> Runtimes) -> Rig {
    let h = host(http).await;
    let base = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecrets::default());
    let local = LocalHost::for_test(
        h.state.db.conn.clone(),
        secrets.clone(),
        base.path(),
        runtimes(base.path()),
    )
    .await;
    *local.registry.lock().unwrap() = Some(Box::new(|kind, name, version| {
        if kind != PackageKind::Npm {
            return Err(PackageError::NoWheel);
        }
        match (name, version) {
            ("notes-mcp", None) => Ok(pin(name, "2.0.0")),
            ("notes-mcp", Some("1.0.0" | "2.0.0")) => Ok(pin(name, version.unwrap())),
            _ => Err(PackageError::NotFound),
        }
    }));
    let service = Connectors::new(
        h.state.db.conn.clone(),
        Arc::new(McpFactory::new(
            Arc::new(SystemResolver),
            Some(local.clone()),
        )),
        secrets.clone(),
    );
    assert!(h.state.connectors.set(Arc::new(service)).is_ok());
    Rig {
        h,
        local,
        secrets,
        _base: base,
    }
}

async fn rig(path: Option<OsString>) -> Rig {
    rig_over(false, |base| Runtimes::new(base.join("runtimes"), path)).await
}

fn package_body() -> Value {
    json!({
        "package": { "type": "npm", "name": "notes-mcp", "version": "1.0.0" },
        "label": "Notes",
        "args": ["--root", "{folder:notes}"],
        "env": [{ "name": "LOG_LEVEL", "value": "info" }],
        "folders": [{ "name": "notes", "write": true }],
        "secrets": { "NOTES_TOKEN": "tok-5d2e" },
    })
}

/// The answer must hold neither a hash nor the key.
fn clean(value: &Value) {
    let text = value.to_string();
    assert!(
        !text.contains("integrity") && !text.contains("sha512"),
        "{text}"
    );
    assert!(!text.contains("tok-5d2e"), "{text}");
}

#[tokio::test]
async fn a_package_is_looked_up_and_shown_without_its_hashes() {
    let rig = rig(None).await;
    let latest = rig
        .h
        .ok(
            "connector.package.resolve",
            json!({ "type": "npm", "name": "notes-mcp" }),
        )
        .await;
    clean(&latest);
    assert_eq!(
        latest["package"],
        json!({ "type": "npm", "name": "notes-mcp", "version": "2.0.0" })
    );
    assert_eq!(latest["bins"], json!(["notes-mcp", "notes-admin"]));
    assert_eq!(latest["description"], "Keeps notes");

    let exact = rig
        .h
        .ok(
            "connector.package.resolve",
            json!({ "type": "npm", "name": "notes-mcp", "version": "1.0.0" }),
        )
        .await;
    assert_eq!(exact["package"]["version"], "1.0.0");

    for (body, status, code) in [
        (
            json!({ "type": "npm", "name": "nobody-mcp" }),
            StatusCode::NOT_FOUND,
            "not_found",
        ),
        (
            json!({ "type": "pypi", "name": "no-wheel" }),
            StatusCode::UNPROCESSABLE_ENTITY,
            "package_unsupported",
        ),
        (
            json!({ "type": "npm", "name": "" }),
            StatusCode::BAD_REQUEST,
            "invalid_input",
        ),
        (
            json!({ "type": "gem", "name": "x" }),
            StatusCode::BAD_REQUEST,
            "invalid_request",
        ),
    ] {
        assert_eq!(
            rig.h.err("connector.package.resolve", body.clone()).await,
            (status, code.to_string()),
            "{body}"
        );
    }

    // A paired device may look a package up.
    let device = bearer_device(&rig.h, "dev-1").await;
    let (status, _) = rig
        .h
        .call_as(
            &device,
            "connector.package.resolve",
            json!({ "type": "npm", "name": "notes-mcp" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn without_a_sandbox_local_operations_say_so() {
    let h = host(false).await;
    let service = Connectors::new(
        h.state.db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        Arc::new(MemorySecrets::default()),
    );
    assert!(h.state.connectors.set(Arc::new(service)).is_ok());
    for (op, body) in [
        (
            "connector.package.resolve",
            json!({ "type": "npm", "name": "notes-mcp" }),
        ),
        ("connector.create", package_body()),
        ("connector.runtime.install", json!({ "runtime": "node" })),
    ] {
        let (status, code) = h.err(op, body).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::CONFLICT, "stdio_requires_sandbox"),
            "{op}"
        );
    }
    let status = h.ok("connector.runtime.status", json!({})).await;
    assert_eq!(status["supported"], false);
    assert_eq!(status["node"]["state"], "missing");
    assert_eq!(status["node"]["need"], "Node 22.21 or later");
    assert_eq!(status["uv"]["need"], "uv 0.5 or later");
}

#[tokio::test]
async fn create_package_without_folder_approval_is_folders_needed() {
    let (_node, path) = node_on_path();
    let rig = rig(Some(path)).await;
    let created = rig.h.ok("connector.create", package_body()).await;
    clean(&created);
    // Added, and waiting for a folder.
    assert_eq!(created["validation_error"]["code"], "folders_needed");
    let connector = &created["connector"];
    assert_eq!(connector["status"], "error");
    assert_eq!(connector["name"], "notes-mcp");
    assert_eq!(connector["label"], "Notes");
    assert_eq!(connector["auth"], "key");
    assert_eq!(connector["url"], "");
    assert_eq!(
        connector["local"],
        json!({
            "package": { "type": "npm", "name": "notes-mcp", "version": "1.0.0" },
            "bin": null,
            "state_scope": "session",
            "install": "none",
            "install_error": null,
            "folders": [{ "name": "notes", "path": null, "write": true, "can_write": true }],
            "keys": ["NOTES_TOKEN"],
            "blocked_hosts": [],
            "allowed_hosts": [],
            "runtime_needed": null,
        })
    );
    // The key is in the keychain under the connector, not in the definition.
    let id = connector["connector_id"].as_str().unwrap();
    assert_eq!(rig.secrets.names().len(), 1, "{:?}", rig.secrets.names());
    assert!(rig.secrets.names()[0].starts_with(&format!("connector:{id}:")));
    let listed = rig.h.ok("connector.list", json!({})).await;
    assert_eq!(listed["connectors"][0]["local"], connector["local"]);
}

#[tokio::test]
async fn one_key_of_several_is_replaced_by_name() {
    let (_node, path) = node_on_path();
    let rig = rig(Some(path)).await;
    let mut body = package_body();
    body["secrets"] = json!({ "NOTES_TOKEN": "tok-5d2e", "OTHER_KEY": "other-1" });
    let created = rig.h.ok("connector.create", body).await;
    let connector = &created["connector"];
    assert_eq!(
        connector["local"]["keys"],
        json!(["NOTES_TOKEN", "OTHER_KEY"])
    );
    let id = connector["connector_id"].as_str().unwrap();
    let get = |name: &str| {
        use crate::connectors::credentials::SecretStore;
        rig.secrets.get(&format!("connector:{id}:{name}")).unwrap()
    };

    let set = |field: Option<&str>, secret: &str| {
        let mut body = json!({ "connector_id": id, "secret": secret });
        if let Some(field) = field {
            body["field"] = json!(field);
        }
        body
    };
    // Only the one named changes.
    let answer = rig
        .h
        .ok("connector.set_secret", set(Some("OTHER_KEY"), " other-2 "))
        .await;
    assert!(!answer.to_string().contains("other-2"));
    assert_eq!(get("OTHER_KEY").as_deref(), Some("other-2"));
    assert_eq!(get("NOTES_TOKEN").as_deref(), Some("tok-5d2e"));
    // A name the connector doesn't have, or a blank key, stores nothing.
    for (field, secret) in [(Some("NOPE"), "x"), (Some("NOTES_TOKEN"), " ")] {
        let (status, code) = rig.h.err("connector.set_secret", set(field, secret)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{field:?} {code}");
    }
    assert_eq!(get("NOTES_TOKEN").as_deref(), Some("tok-5d2e"));
    // Without a name, several keys are not guessed at.
    let (status, _) = rig.h.err("connector.set_secret", set(None, "x")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(get("NOTES_TOKEN").as_deref(), Some("tok-5d2e"));
    assert_eq!(get("OTHER_KEY").as_deref(), Some("other-2"));
}

#[tokio::test]
async fn client_cannot_send_hash() {
    let rig = rig(None).await;
    let mut body = package_body();
    body["package"]["integrity"] = json!(format!("sha512-{}", "A".repeat(86) + "=="));
    let (status, _) = rig.h.err("connector.create", body).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let mut body = package_body();
    body["package"]["sha256"] = json!(["0".repeat(64)]);
    assert_eq!(
        rig.h.err("connector.create", body).await.0,
        StatusCode::BAD_REQUEST
    );
    assert!(store::connectors(&rig.h.state.db.conn)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_package_is_added_by_itself_and_every_part_is_checked_first() {
    let rig = rig(None).await;
    let with = |edit: fn(&mut Value)| {
        let mut body = package_body();
        edit(&mut body);
        body
    };
    for (what, body) in [
        (
            "a url beside it",
            with(|b| b["url"] = json!("https://x.example/mcp")),
        ),
        (
            "a catalog id",
            with(|b| b["catalog_id"] = json!("filesystem")),
        ),
        ("one secret", with(|b| b["secret"] = json!("x"))),
        (
            "an unknown version",
            with(|b| b["package"]["version"] = json!("9.9.9")),
        ),
        (
            "a range",
            with(|b| b["package"]["version"] = json!("^1.0.0")),
        ),
        ("a command it lacks", with(|b| b["bin"] = json!("other"))),
        ("a literal path", with(|b| b["args"] = json!(["/Users/x"]))),
        (
            "an unlisted folder",
            with(|b| b["args"] = json!(["{folder:other}"])),
        ),
        (
            "a proxy variable",
            with(|b| b["env"] = json!([{ "name": "HTTPS_PROXY", "value": "x" }])),
        ),
        (
            "home as the folder",
            with(|b| {
                b["folders"] = json!([{ "name": "notes", "path": dirs::home_dir().unwrap() }])
            }),
        ),
        (
            "an empty key",
            with(|b| b["secrets"] = json!({ "NOTES_TOKEN": " " })),
        ),
    ] {
        let (status, code) = rig.h.err("connector.create", body).await;
        assert!(
            matches!(status, StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND),
            "{what}: {status} {code}"
        );
    }
    // Nothing was kept from any of them.
    assert!(store::connectors(&rig.h.state.db.conn)
        .await
        .unwrap()
        .is_empty());
    assert!(rig.secrets.names().is_empty());

    // Local fields without a package are for no one.
    let mut form = json!({ "name": "Fake", "url": "https://x.example/mcp", "auth": { "kind": "none" }, "label": "W" });
    form["args"] = json!(["x"]);
    assert_eq!(
        rig.h.err("connector.create", form).await.0,
        StatusCode::BAD_REQUEST
    );
    let mut form = json!({ "name": "Fake", "url": "https://x.example/mcp", "auth": { "kind": "none" }, "label": "W" });
    form["folders"] = json!([{ "name": "a" }]);
    assert_eq!(
        rig.h.err("connector.create", form).await.0,
        StatusCode::BAD_REQUEST
    );

    // A paired device never adds one.
    let device = bearer_device(&rig.h, "dev-1").await;
    let (status, _) = rig
        .h
        .call_as(&device, "connector.create", package_body())
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

/// A connector added with its folder not yet approved; its id.
async fn waiting(rig: &Rig) -> String {
    let created = rig.h.ok("connector.create", package_body()).await;
    created["connector"]["connector_id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn folders_are_approved_after_and_the_connector_shows_them() {
    let (_node, path) = node_on_path();
    let rig = rig(Some(path)).await;
    let id = waiting(&rig).await;
    let notes = tempfile::tempdir().unwrap();
    let approved = rig
        .h
        .ok(
            "connector.folders.set",
            json!({ "connector_id": id, "folders": [{ "name": "notes", "path": notes.path(), "write": false }] }),
        )
        .await;
    let folder = &approved["connector"]["local"]["folders"][0];
    assert_eq!(
        folder["path"],
        notes.path().canonicalize().unwrap().to_str().unwrap()
    );
    assert_eq!(
        (&folder["write"], &folder["can_write"]),
        (&json!(false), &json!(true))
    );

    // With it approved the next thing the server lacks is its package: this
    // Node has no npm, so nothing is fetched from anywhere.
    let (status, code) = rig
        .h
        .err("connector.validate", json!({ "connector_id": id }))
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "install_failed")
    );
    let listed = rig.h.ok("connector.list", json!({})).await;
    assert_eq!(listed["connectors"][0]["local"]["install"], "failed");
    assert!(listed["connectors"][0]["local"]["install_error"].is_string());
}

#[tokio::test]
async fn a_folder_that_cannot_be_approved_says_why_and_changes_nothing() {
    let rig = rig(None).await;
    let id = waiting(&rig).await;
    let notes = tempfile::tempdir().unwrap();
    rig.h
        .ok(
            "connector.folders.set",
            json!({ "connector_id": id, "folders": [{ "name": "notes", "path": notes.path() }] }),
        )
        .await;
    for folders in [
        json!([{ "name": "notes", "path": dirs::home_dir().unwrap() }]),
        json!([{ "name": "notes", "path": "/" }]),
        json!([{ "name": "notes", "path": "/no/such/folder" }]),
        json!([{ "name": "other", "path": notes.path() }]),
        json!([{ "name": "notes", "path": notes.path() }, { "name": "notes" }]),
    ] {
        let (status, code) = rig
            .h
            .err(
                "connector.folders.set",
                json!({ "connector_id": id, "folders": folders }),
            )
            .await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_input"),
            "{folders}"
        );
    }
    // What was approved still is.
    let listed = rig.h.ok("connector.list", json!({})).await;
    assert!(listed["connectors"][0]["local"]["folders"][0]["path"].is_string());
    // Leaving a slot out takes its approval back.
    let cleared = rig
        .h
        .ok(
            "connector.folders.set",
            json!({ "connector_id": id, "folders": [] }),
        )
        .await;
    assert_eq!(
        cleared["connector"]["local"]["folders"][0]["path"],
        Value::Null
    );

    let (status, code) = rig
        .h
        .err(
            "connector.folders.set",
            json!({ "connector_id": "nope", "folders": [] }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::NOT_FOUND, "not_found")
    );
    let device = bearer_device(&rig.h, "dev-1").await;
    let (status, _) = rig
        .h
        .call_as(
            &device,
            "connector.folders.set",
            json!({ "connector_id": id, "folders": [] }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_blocked_host_is_listed_and_allowing_it_moves_it_to_allowed() {
    let rig = rig(None).await;
    let id = waiting(&rig).await;
    store::record_blocked(&rig.h.state.db.conn, &id, "https://api.github.com")
        .await
        .unwrap();
    store::record_blocked(&rig.h.state.db.conn, &id, "https://api.github.com")
        .await
        .unwrap();
    let listed = rig.h.ok("connector.list", json!({})).await;
    let local = &listed["connectors"][0]["local"];
    assert_eq!(
        local["blocked_hosts"][0]["origin"],
        "https://api.github.com"
    );
    assert_eq!(local["blocked_hosts"][0]["count"], 2);
    assert!(local["blocked_hosts"][0]["last_at"].is_string());

    let allowed = rig
        .h
        .ok(
            "connector.endpoint.allow",
            json!({ "connector_id": id, "origin": "https://api.github.com" }),
        )
        .await;
    let local = &allowed["connector"]["local"];
    assert_eq!(local["blocked_hosts"], json!([]));
    assert_eq!(local["allowed_hosts"], json!(["https://api.github.com"]));

    let removed = rig
        .h
        .ok(
            "connector.endpoint.remove",
            json!({ "connector_id": id, "origin": "https://api.github.com" }),
        )
        .await;
    assert_eq!(removed["connector"]["local"]["allowed_hosts"], json!([]));

    // Not an origin, a private address, an unknown connector, a device.
    for origin in ["not a url", "http://127.0.0.1:9"] {
        let (status, code) = rig
            .h
            .err(
                "connector.endpoint.allow",
                json!({ "connector_id": id, "origin": origin }),
            )
            .await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_input"),
            "{origin}"
        );
    }
    let (status, _) = rig
        .h
        .err(
            "connector.endpoint.allow",
            json!({ "connector_id": "nope", "origin": "https://a.example" }),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let device = bearer_device(&rig.h, "dev-1").await;
    for op in ["connector.endpoint.allow", "connector.endpoint.remove"] {
        let (status, _) = rig
            .h
            .call_as(
                &device,
                op,
                json!({ "connector_id": id, "origin": "https://a.example" }),
            )
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{op}");
    }
}

#[tokio::test]
async fn a_remote_connector_allows_hosts_for_its_apps_and_has_no_local_part() {
    let rig = rig(None).await;
    let created = rig
        .h
        .ok(
            "connector.create",
            json!({ "name": "Remote", "url": "https://remote.invalid/mcp", "auth": { "kind": "none" }, "label": "Work" }),
        )
        .await;
    let remote = &created["connector"];
    assert_eq!(remote["local"], Value::Null);
    assert_eq!(remote["blocked_hosts"], json!([]));
    assert_eq!(remote["allowed_hosts"], json!([]));
    let id = remote["connector_id"].as_str().unwrap();
    // An MCP App of it was refused a host.
    store::record_blocked(&rig.h.state.db.conn, id, "https://a.example")
        .await
        .unwrap();
    let listed = rig.h.ok("connector.list", json!({})).await;
    assert_eq!(
        listed["connectors"][0]["blocked_hosts"][0]["origin"],
        "https://a.example"
    );
    let allowed = rig
        .h
        .ok(
            "connector.endpoint.allow",
            json!({ "connector_id": id, "origin": "https://a.example" }),
        )
        .await;
    assert_eq!(allowed["connector"]["blocked_hosts"], json!([]));
    assert_eq!(
        allowed["connector"]["allowed_hosts"],
        json!(["https://a.example"])
    );
    assert_eq!(allowed["connector"]["local"], Value::Null);
    let (status, code) = rig
        .h
        .err(
            "connector.folders.set",
            json!({ "connector_id": id, "folders": [] }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_input")
    );
}

#[tokio::test]
async fn a_connector_without_its_runtime_says_what_it_needs() {
    let rig = rig(Some(OsString::new())).await;
    let id = waiting(&rig).await;
    let listed = rig.h.ok("connector.list", json!({})).await;
    assert_eq!(
        listed["connectors"][0]["local"]["runtime_needed"],
        json!({
            "runtime": "node", "need": "Node 22.21 or later", "found": null
        })
    );
    assert_eq!(listed["connectors"][0]["connector_id"], id.as_str());
    assert_eq!(
        listed["connectors"][0]["error"],
        "Needs Node 22.21 or later"
    );
    assert_eq!(listed["connectors"][0]["status"], "error");

    let status = rig.h.ok("connector.runtime.status", json!({})).await;
    assert_eq!(status["supported"], true);
    assert_eq!(
        status["node"],
        json!({
            "state": "missing", "version": null, "source": null,
            "need": "Node 22.21 or later", "found": null,
            "done": null, "total": null, "error": null,
        })
    );
    assert_eq!(status["uv"]["state"], "missing");
}

#[tokio::test]
async fn a_runtime_that_is_there_is_ready_and_installing_it_starts_nothing() {
    let (_node, path) = node_on_path();
    let rig = rig(Some(path)).await;
    let status = rig.h.ok("connector.runtime.status", json!({})).await;
    assert_eq!(status["node"]["state"], "ready");
    assert_eq!(status["node"]["version"], "24.6.0");
    assert_eq!(status["node"]["source"], "user");
    let install = rig
        .h
        .ok("connector.runtime.install", json!({ "runtime": "node" }))
        .await;
    assert_eq!(install["runtime"], "node");
    assert_eq!(install["state"]["state"], "ready");
    let (status, _) = rig
        .h
        .err("connector.runtime.install", json!({ "runtime": "ruby" }))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let device = bearer_device(&rig.h, "dev-1").await;
    let (status, _) = rig
        .h
        .call_as(
            &device,
            "connector.runtime.install",
            json!({ "runtime": "uv" }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // A device may see how the runtimes stand.
    let (status, _) = rig
        .h
        .call_as(&device, "connector.runtime.status", json!({}))
        .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn an_install_that_fails_is_told_on_the_feed_with_why() {
    let rig = rig_over(
        true,
        crate::connectors::local::children::tests::runtimes_that_cannot_download,
    )
    .await;
    let (mut feed, _) = rig.h.feed().await;
    let started = rig
        .h
        .ok("connector.runtime.install", json!({ "runtime": "uv" }))
        .await;
    assert_eq!(started["state"]["state"], "installing");
    assert_eq!(started["state"]["need"], "uv 0.5 or later");
    let event = tokio::time::timeout(
        Duration::from_secs(10),
        rig.h.host_event(
            &mut feed,
            "the end",
            event_is("connector.runtime.updated", |p| {
                p["runtime"] == "uv" && p["state"]["state"] == "missing"
            }),
        ),
    )
    .await
    .expect("told in time");
    let state = &event["event"]["payload"]["state"];
    assert!(state["error"]
        .as_str()
        .unwrap()
        .starts_with("Couldn't download uv"));
    let status = rig.h.ok("connector.runtime.status", json!({})).await;
    assert_eq!(status["uv"]["error"], state["error"]);
    assert_eq!(status["node"]["error"], Value::Null);
    let _ = &rig.local;
}

#[tokio::test]
async fn the_catalog_lists_the_local_entries_with_their_folders() {
    let rig = rig(None).await;
    let list = rig.h.ok("connector.catalog.list", json!({})).await;
    let entries = list["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 22);
    let filesystem = entries
        .iter()
        .find(|e| e["catalog_id"] == "filesystem")
        .unwrap();
    assert_eq!(filesystem["url"], "");
    assert_eq!(filesystem["auth"], "none");
    assert_eq!(filesystem["local"]["package"]["type"], "npm");
    assert_eq!(
        filesystem["local"]["package"]["name"],
        "@modelcontextprotocol/server-filesystem"
    );
    assert_eq!(
        filesystem["local"]["folders"],
        json!([{ "name": "files", "write": true }])
    );
    clean(&list);
    let fetch = entries.iter().find(|e| e["catalog_id"] == "fetch").unwrap();
    assert_eq!(fetch["local"]["package"]["type"], "pypi");
    assert_eq!(fetch["local"]["folders"], json!([]));
    let linear = entries
        .iter()
        .find(|e| e["catalog_id"] == "linear")
        .unwrap();
    assert_eq!(linear["local"], Value::Null);
}

#[tokio::test]
async fn a_catalog_server_waits_for_its_folder_and_takes_only_its_own_fields() {
    let (_node, path) = node_on_path();
    let rig = rig(Some(path)).await;
    let created = rig
        .h
        .ok("connector.create", json!({ "catalog_id": "filesystem" }))
        .await;
    assert_eq!(created["validation_error"]["code"], "folders_needed");
    assert_eq!(created["connector"]["name"], "Filesystem");
    assert_eq!(created["connector"]["local"]["folders"][0]["name"], "files");
    let list = rig.h.ok("connector.catalog.list", json!({})).await;
    let added = list["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["catalog_id"] == "filesystem")
        .unwrap();
    assert_eq!(added["added"], true);

    // A folder the entry doesn't ask for, or one that can't be given.
    for body in [
        json!({ "catalog_id": "filesystem", "label": "Two", "folders": [{ "name": "other", "path": "/tmp" }] }),
        json!({ "catalog_id": "filesystem", "label": "Two", "folders": [{ "name": "files", "path": dirs::home_dir().unwrap() }] }),
        json!({ "catalog_id": "linear", "folders": [{ "name": "files" }] }),
        json!({ "catalog_id": "filesystem", "url": "https://x.example/mcp" }),
        json!({ "catalog_id": "filesystem", "args": ["x"] }),
    ] {
        let (status, _) = rig.h.err("connector.create", body.clone()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    }
    assert_eq!(
        store::connectors(&rig.h.state.db.conn).await.unwrap().len(),
        1
    );
}

// ── from agents' settings and the Registry ───────────────────────────────

use crate::connectors::import::tests as agents;
use crate::connectors::registry::tests::{server, FakeRegistry};

/// A home folder with Claude Code's settings holding `servers`.
fn home_with(servers: Value) -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    agents::put(
        home.path(),
        ".claude.json",
        &json!({ "mcpServers": servers }).to_string(),
    );
    home
}

async fn in_home<F: std::future::Future>(home: &tempfile::TempDir, body: F) -> F::Output {
    temp_env::async_with_vars(agents::pinned(home.path()), body).await
}

#[tokio::test]
async fn an_npx_server_is_scanned_with_what_it_needs_and_imported_with_what_the_user_chose() {
    let notes = tempfile::tempdir().unwrap();
    let home = home_with(json!({
        "notes": {
            "command": "npx",
            "args": ["-y", "notes-mcp", notes.path()],
            "env": { "NOTES_TOKEN": "${NOTES_TOKEN}", "NOTES_KEEP": "sk-LITERAL-4e1c" }
        }
    }));
    let (_node, path) = node_on_path();
    let rig = rig(Some(path)).await;
    let scan = in_home(&home, rig.h.ok("connector.import.scan", json!({}))).await;
    assert!(!scan.to_string().contains("sk-LITERAL-4e1c"), "{scan}");
    let server = &scan["servers"][0];
    assert_eq!(
        (&server["transport"], &server["importable"]),
        (&json!("stdio"), &json!(true))
    );
    let local = &server["local"];
    assert_eq!(
        local["package"],
        json!({ "type": "npm", "name": "notes-mcp", "version": null })
    );
    assert_eq!(
        local["args"],
        json!([format!(
            "{{folder:{}}}",
            local["folders"][0]["name"].as_str().unwrap()
        )])
    );
    assert_eq!(local["folders"][0]["path"], notes.path().to_str().unwrap());
    // Imported folders start read-only; the person turns writing on.
    assert_eq!(local["folders"][0]["write"], false);
    assert_eq!(
        local["keys"],
        json!([
            { "name": "NOTES_KEEP", "has_value": true },
            { "name": "NOTES_TOKEN", "has_value": false },
        ])
    );
    let key = server["key"].as_str().unwrap();
    let folder = local["folders"][0]["name"].as_str().unwrap();

    // The key the settings lack must be typed in; a version must be chosen
    // from what exists.
    let apply = |item: Value| {
        let rig = &rig;
        let home = &home;
        async move {
            in_home(
                home,
                rig.h
                    .ok("connector.import.apply", json!({ "imports": [item] })),
            )
            .await
        }
    };
    let missing = apply(json!({ "key": key, "version": "1.0.0",
        "folders": [{ "name": folder, "path": notes.path() }] }))
    .await;
    assert_eq!(missing["results"][0]["error"]["code"], "invalid_input");
    assert!(store::connectors(&rig.h.state.db.conn)
        .await
        .unwrap()
        .is_empty());
    assert!(rig.secrets.names().is_empty());

    let applied = apply(json!({ "key": key, "label": "Notes", "version": "1.0.0",
        "folders": [{ "name": folder, "path": notes.path(), "write": false }],
        "secrets": { "NOTES_TOKEN": "tok-typed" } }))
    .await;
    let result = &applied["results"][0];
    assert_eq!(result["error"], Value::Null, "{result}");
    // Folder, key and package are in place; what stops it now is the
    // package, which this Node can't install.
    assert_eq!(result["validation_error"]["code"], "install_failed");
    let listed = rig.h.ok("connector.list", json!({})).await;
    let connector = &listed["connectors"][0];
    assert_eq!(connector["local"]["package"]["version"], "1.0.0");
    assert_eq!(connector["local"]["folders"][0]["write"], false);
    // Writing can still be turned on later.
    assert_eq!(connector["local"]["folders"][0]["can_write"], true);
    assert!(connector["local"]["folders"][0]["path"].is_string());
    assert_eq!(rig.secrets.names().len(), 2);
    clean(&listed);
    assert!(!listed.to_string().contains("sk-LITERAL-4e1c"));
}

#[tokio::test]
async fn an_import_cannot_change_what_the_settings_pin_or_name_what_they_lack() {
    let home = home_with(json!({
        "pinned": { "command": "npx", "args": ["-y", "notes-mcp@1.0.0"] },
        "remote": { "type": "http", "url": "https://import-open.invalid/mcp" },
    }));
    let rig = rig(None).await;
    let scan = in_home(&home, rig.h.ok("connector.import.scan", json!({}))).await;
    let key = |name: &str| {
        scan["servers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["name"] == name)
            .unwrap()["key"]
            .clone()
    };
    for item in [
        json!({ "key": key("pinned"), "version": "2.0.0" }),
        json!({ "key": key("pinned"), "folders": [{ "name": "nope" }] }),
        json!({ "key": key("pinned"), "secrets": { "OTHER": "x" } }),
        json!({ "key": key("remote"), "version": "1.0.0" }),
    ] {
        let applied = in_home(
            &home,
            rig.h.ok(
                "connector.import.apply",
                json!({ "imports": [item.clone()] }),
            ),
        )
        .await;
        assert_eq!(
            applied["results"][0]["error"]["code"], "invalid_input",
            "{item}"
        );
    }
    assert!(store::connectors(&rig.h.state.db.conn)
        .await
        .unwrap()
        .is_empty());

    // Both are listed as one that can't be added where nothing is sandboxed.
    let h = host(false).await;
    let service = Connectors::new(
        h.state.db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        Arc::new(MemorySecrets::default()),
    );
    assert!(h.state.connectors.set(Arc::new(service)).is_ok());
    let scan = in_home(&home, h.ok("connector.import.scan", json!({}))).await;
    let pinned = scan["servers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "pinned")
        .unwrap();
    assert_eq!(pinned["importable"], false);
    assert!(pinned["reason"]
        .as_str()
        .unwrap()
        .contains("Local connectors"));
}

async fn rig_with_registry(servers: Vec<Value>, rig: &Rig) -> FakeRegistry {
    let fake = FakeRegistry::start(servers).await;
    assert!(rig
        .h
        .state
        .connector_registry
        .set(Arc::new(fake.registry()))
        .is_ok());
    fake
}

fn package_entry() -> Value {
    let mut raw = server("com.example/notes", "1.0.0", Value::Null);
    raw["server"]["packages"] = json!([{
        "registryType": "npm",
        "identifier": "notes-mcp",
        "version": "1.0.0",
        "transport": { "type": "stdio" },
        "packageArguments": [{ "type": "positional", "value": "serve" }],
        "environmentVariables": [
            { "name": "NOTES_TOKEN", "isRequired": true, "isSecret": true },
            { "name": "NOTES_REGION", "default": "eu" }
        ]
    }]);
    raw
}

#[tokio::test]
async fn registry_npm_package_addable() {
    let rig = rig(None).await;
    let _fake = rig_with_registry(vec![package_entry()], &rig).await;
    let found = rig
        .h
        .ok("connector.registry.search", json!({ "query": "notes" }))
        .await;
    let entry = &found["entries"][0];
    assert_eq!(entry["available"], true, "{entry}");
    assert_eq!(entry["url"], Value::Null);
    assert_eq!(
        entry["local"],
        json!({
            "package": { "type": "npm", "name": "notes-mcp", "version": "1.0.0" },
            "env": [{ "name": "NOTES_TOKEN", "required": true, "secret": true }],
            "folders": [],
            "note": null,
        })
    );

    // Its key is required, as for any server that asks for one.
    let body = json!({ "registry": { "name": "com.example/notes", "version": "1.0.0" } });
    let (status, _) = rig.h.err("connector.create", body.clone()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let mut with_key = body.clone();
    with_key["secrets"] = json!({ "NOTES_TOKEN": "tok-5d2e" });
    let created = rig.h.ok("connector.create", with_key).await;
    clean(&created);
    let connector = &created["connector"];
    assert_eq!(connector["name"], "notes");
    assert_eq!(connector["local"]["package"]["version"], "1.0.0");
    assert_eq!(connector["auth"], "key");
    // Its package is pinned by the Host, not taken on the Registry's word.
    assert_eq!(rig.secrets.names().len(), 1);

    // One more at a version the Registry doesn't have.
    let (status, _) = rig
        .h
        .err(
            "connector.create",
            json!({ "registry": { "name": "com.example/notes", "version": "9.9.9" }, "secrets": { "NOTES_TOKEN": "x" } }),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_registry_package_that_takes_a_folder_asks_for_it() {
    let (_node, path) = node_on_path();
    let rig = rig(Some(path)).await;
    let mut raw = package_entry();
    raw["server"]["packages"][0]["packageArguments"] = json!([
        { "type": "positional", "valueHint": "notes_dir", "format": "filepath", "isRequired": true }
    ]);
    raw["server"]["packages"][0]["environmentVariables"] = json!([]);
    let _fake = rig_with_registry(vec![raw], &rig).await;
    let found = rig
        .h
        .ok("connector.registry.search", json!({ "query": "notes" }))
        .await;
    let entry = &found["entries"][0];
    assert_eq!(entry["available"], true, "{entry}");
    assert_eq!(
        entry["local"]["folders"],
        json!([{ "name": "notes_dir", "write": true }])
    );

    // Added without the folder, it waits for one.
    let body = json!({ "registry": { "name": "com.example/notes", "version": "1.0.0" } });
    let created = rig.h.ok("connector.create", body).await;
    assert_eq!(created["validation_error"]["code"], "folders_needed");
    assert_eq!(
        created["connector"]["local"]["folders"],
        json!([{ "name": "notes_dir", "path": null, "write": true, "can_write": true }])
    );
}

#[tokio::test]
async fn a_registry_package_is_not_available_where_nothing_is_sandboxed() {
    let h = host(false).await;
    let service = Connectors::new(
        h.state.db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        Arc::new(MemorySecrets::default()),
    );
    assert!(h.state.connectors.set(Arc::new(service)).is_ok());
    let fake = FakeRegistry::start(vec![package_entry()]).await;
    assert!(h
        .state
        .connector_registry
        .set(Arc::new(fake.registry()))
        .is_ok());
    let found = h
        .ok("connector.registry.search", json!({ "query": "notes" }))
        .await;
    let entry = &found["entries"][0];
    // A Host without local connectors says why, and refuses it.
    assert_eq!(entry["available"], false);
    assert!(entry["reason"].is_string());
    let (status, code) = h
        .err(
            "connector.create",
            json!({ "registry": { "name": "com.example/notes", "version": "1.0.0" }, "secrets": { "NOTES_TOKEN": "x" } }),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "stdio_requires_sandbox")
    );
}
