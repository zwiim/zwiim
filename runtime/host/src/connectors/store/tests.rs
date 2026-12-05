use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use sea_orm::{ActiveModelTrait, EntityTrait, Set};

use super::{
    allow_endpoint, allowed_hosts, blocked_hosts, connector, connectors, create_connector,
    definition, endpoint_rules, folders, lock, record_blocked, record_revocation, remove_allowed,
    save_definition, save_discovered_endpoints, save_lock, save_tool_snapshot, service_rules,
    set_folders, set_status, switch_to_oauth, tools, ApprovedFolder, ConnectorStatus,
    CredentialStore, RevocationStep, SnapshotChanges, StoreError, MAX_BLOCKED_HOSTS,
};
use crate::connectors::definition::{
    from_user, Auth, Endpoint, FolderSlot, Package, Purpose, Runtime, StateScope, StdioRuntime,
    UserAuth, UserConnector,
};
use crate::connectors::egress::{EndpointRule, NetworkClass};
use crate::connectors::upstream::ToolDefinition;
use crate::db::entities::{connector_definition, connector_install};
use crate::db::test_helpers::fresh_in_memory_db;

fn user_definition(url: &str) -> crate::connectors::definition::ConnectorDefinition {
    let input = UserConnector {
        name: "Linear".into(),
        url: url.into(),
        auth: UserAuth::Bearer,
        network: NetworkClass::Public,
    };
    from_user(input, chrono::Utc::now()).unwrap()
}

#[tokio::test]
async fn a_definition_is_stored_and_read_back_with_its_columns() {
    let db = fresh_in_memory_db().await;
    let def = user_definition("https://mcp.linear.app/mcp");
    save_definition(&db.conn, &def).await.unwrap();

    assert_eq!(
        definition(&db.conn, &def.id).await.unwrap(),
        Some(def.clone())
    );
    assert_eq!(definition(&db.conn, "custom_none").await.unwrap(), None);
    let row = connector_definition::Entity::find_by_id(def.id.clone())
        .one(&db.conn)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(row.zcd_version, 1);
    assert_eq!(row.trust, "user");
    assert_eq!(row.runtime_kind, "mcp_http");
    assert_eq!(row.hash, def.hash());
}

#[tokio::test]
async fn saving_again_replaces_the_record_and_keeps_its_creation_time() {
    let db = fresh_in_memory_db().await;
    let mut def = user_definition("https://mcp.linear.app/mcp");
    save_definition(&db.conn, &def).await.unwrap();
    let created = connector_definition::Entity::find_by_id(def.id.clone())
        .one(&db.conn)
        .await
        .unwrap()
        .unwrap()
        .created_at;

    def.display.name = "Linear (work)".into();
    def.runtime = Runtime::McpHttp {
        url: "https://mcp.linear.app/v2/mcp".into(),
        protocol: None,
    };
    save_definition(&db.conn, &def).await.unwrap();
    let row = connector_definition::Entity::find_by_id(def.id.clone())
        .one(&db.conn)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(row.created_at, created);
    assert_eq!(row.hash, def.hash());
    assert_eq!(definition(&db.conn, &def.id).await.unwrap(), Some(def));
}

#[tokio::test]
async fn an_invalid_definition_is_never_written() {
    let db = fresh_in_memory_db().await;
    let mut def = user_definition("https://mcp.linear.app/mcp");
    def.runtime = Runtime::McpStdio(StdioRuntime {
        package: Package::Npm {
            name: "x".into(),
            version: "^1.0.0".into(),
            integrity: String::new(),
        },
        bin: None,
        args: Vec::new(),
        env: Vec::new(),
        state_scope: StateScope::Session,
    });
    let err = save_definition(&db.conn, &def).await.unwrap_err();
    assert!(
        matches!(&err, StoreError::Definition(e) if e.code() == "package_unpinned"),
        "{err:?}"
    );
    assert_eq!(definition(&db.conn, &def.id).await.unwrap(), None);
}

/// A record that no longer passes the rules (written by hand, or before a
/// rule existed) is refused when read, not used.
#[tokio::test]
async fn a_stored_record_that_fails_validation_is_refused_on_read() {
    let db = fresh_in_memory_db().await;
    let def = user_definition("https://mcp.linear.app/mcp");
    save_definition(&db.conn, &def).await.unwrap();
    let mut json = serde_json::to_value(&def).unwrap();
    json["runtime"] = serde_json::json!({ "kind": "mcp_stdio", "package": {
        "type": "pypi", "name": "x", "version": ">=1", "sha256": ["ab".repeat(32)] } });
    let row = connector_definition::ActiveModel {
        id: Set(def.id.clone()),
        definition_json: Set(json.to_string()),
        ..Default::default()
    };
    row.update(&db.conn).await.unwrap();

    let err = definition(&db.conn, &def.id).await.unwrap_err();
    assert!(
        matches!(&err, StoreError::Definition(e) if e.code() == "package_unpinned"),
        "{err:?}"
    );
}

async fn stored(db: &crate::db::AppDatabase, name: &str) -> String {
    let mut def = user_definition("https://mcp.linear.app/mcp");
    def.display.name = name.into();
    save_definition(&db.conn, &def).await.unwrap();
    def.id
}

#[tokio::test]
async fn a_connector_starts_validating_with_its_definitions_endpoints() {
    let db = fresh_in_memory_db().await;
    let def_id = stored(&db, "Linear").await;
    let def = definition(&db.conn, &def_id).await.unwrap().unwrap();

    let made = create_connector(&db.conn, &def_id, " Work ", CredentialStore::Keychain)
        .await
        .unwrap();
    assert_eq!(made.label, "Work");
    assert_eq!(made.slug, "linear_work");
    assert_eq!(made.status, ConnectorStatus::Validating);
    assert_eq!(made.store, CredentialStore::Keychain);
    assert_eq!(made.definition_hash, def.hash());
    assert_eq!(
        connector(&db.conn, &made.id).await.unwrap(),
        Some(made.clone())
    );

    let rules = endpoint_rules(&db.conn, &made.id).await.unwrap();
    assert_eq!(rules, def.endpoint_rules().unwrap());
    assert!(rules[0].matches(&url::Url::parse("https://mcp.linear.app/mcp").unwrap()));
}

#[tokio::test]
async fn labels_are_unique_per_definition_and_slugs_unique_everywhere() {
    let db = fresh_in_memory_db().await;
    let linear = stored(&db, "Linear").await;
    let other = stored(&db, "Linear").await;
    let keychain = CredentialStore::Keychain;

    let work = create_connector(&db.conn, &linear, "Work", keychain)
        .await
        .unwrap();
    let err = create_connector(&db.conn, &linear, "Work", keychain)
        .await
        .unwrap_err();
    assert!(matches!(err, StoreError::LabelTaken(_)), "{err:?}");
    let home = create_connector(&db.conn, &linear, "Home", keychain)
        .await
        .unwrap();
    assert_eq!(home.slug, "linear_home");
    // Another definition with the same name: same label, its own slug.
    let again = create_connector(&db.conn, &other, "Work", keychain)
        .await
        .unwrap();
    assert_eq!(again.slug, "linear_work_2");

    let all: Vec<String> = connectors(&db.conn)
        .await
        .unwrap()
        .into_iter()
        .map(|c| c.id)
        .collect();
    assert_eq!(all, [work.id, home.id, again.id]);
}

#[tokio::test]
async fn slugs_are_short_plain_names() {
    let db = fresh_in_memory_db().await;
    let def = stored(&db, "Ünïcode ✨ Tools: GitHub Enterprise Server").await;
    let made = create_connector(&db.conn, &def, "My work account", CredentialStore::File)
        .await
        .unwrap();
    assert_eq!(made.slug, "n_code_tools_github_enterprise");
    assert!(made.slug.len() <= 32);
    assert_eq!(made.store, CredentialStore::File);

    let symbols = stored(&db, "✨").await;
    let made = create_connector(&db.conn, &symbols, "✨", CredentialStore::Keychain)
        .await
        .unwrap();
    assert_eq!(made.slug, "connector");
}

#[tokio::test]
async fn a_connector_needs_a_stored_definition_and_a_label() {
    let db = fresh_in_memory_db().await;
    let err = create_connector(&db.conn, "custom_none", "Work", CredentialStore::Keychain)
        .await
        .unwrap_err();
    assert!(matches!(err, StoreError::DefinitionNotFound(_)), "{err:?}");
    let def = stored(&db, "Linear").await;
    for label in ["", "   ", &"x".repeat(41)] {
        let err = create_connector(&db.conn, &def, label, CredentialStore::Keychain)
            .await
            .unwrap_err();
        assert!(
            matches!(err, StoreError::InvalidLabel),
            "{label:?}: {err:?}"
        );
    }
    assert!(connectors(&db.conn).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_revoked_connector_never_becomes_usable_again() {
    let db = fresh_in_memory_db().await;
    let def = stored(&db, "Linear").await;
    let made = create_connector(&db.conn, &def, "Work", CredentialStore::Keychain)
        .await
        .unwrap();

    let failed = set_status(&db.conn, &made.id, ConnectorStatus::Error, Some("401"))
        .await
        .unwrap();
    assert_eq!(failed.last_error.as_deref(), Some("401"));
    assert_eq!(failed.last_validated_at, None);
    let active = set_status(&db.conn, &made.id, ConnectorStatus::Active, None)
        .await
        .unwrap();
    assert_eq!(active.last_error, None);
    assert!(active.last_validated_at.is_some());

    set_status(&db.conn, &made.id, ConnectorStatus::Revoking, None)
        .await
        .unwrap();
    for status in [ConnectorStatus::Active, ConnectorStatus::Validating] {
        let err = set_status(&db.conn, &made.id, status, None)
            .await
            .unwrap_err();
        assert!(
            matches!(err, StoreError::InvalidTransition { .. }),
            "{err:?}"
        );
    }
    set_status(&db.conn, &made.id, ConnectorStatus::Revoked, None)
        .await
        .unwrap();
    let err = set_status(&db.conn, &made.id, ConnectorStatus::Active, None)
        .await
        .unwrap_err();
    assert!(
        matches!(err, StoreError::InvalidTransition { .. }),
        "{err:?}"
    );
    let err = set_status(&db.conn, "missing", ConnectorStatus::Active, None)
        .await
        .unwrap_err();
    assert!(matches!(err, StoreError::ConnectorNotFound(_)), "{err:?}");
}

/// The connector keeps the hash the user confirmed, even after its
/// definition changes, so the change can be noticed.
#[tokio::test]
async fn a_connector_keeps_the_hash_it_was_confirmed_with() {
    let db = fresh_in_memory_db().await;
    let def_id = stored(&db, "Linear").await;
    let made = create_connector(&db.conn, &def_id, "Work", CredentialStore::Keychain)
        .await
        .unwrap();
    let mut def = definition(&db.conn, &def_id).await.unwrap().unwrap();
    def.runtime = Runtime::McpHttp {
        url: "https://mcp.linear.app/v2/mcp".into(),
        protocol: None,
    };
    save_definition(&db.conn, &def).await.unwrap();
    let kept = connector(&db.conn, &made.id).await.unwrap().unwrap();
    assert_eq!(kept.definition_hash, made.definition_hash);
    assert_ne!(kept.definition_hash, def.hash());
}

fn tool(name: &str, description: &str) -> ToolDefinition {
    ToolDefinition {
        name: name.into(),
        title: None,
        description: Some(description.into()),
        input_schema: serde_json::json!({ "type": "object" }),
        output_schema: Some(serde_json::json!({ "type": "object" })),
        annotations: Some(serde_json::json!({ "readOnlyHint": true })),
        ui: None,
    }
}

fn names(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

async fn connected(db: &crate::db::AppDatabase) -> String {
    let def = stored(db, "Linear").await;
    create_connector(&db.conn, &def, "Work", CredentialStore::Keychain)
        .await
        .unwrap()
        .id
}

#[tokio::test]
async fn a_snapshot_reports_what_each_listing_changed() {
    let db = fresh_in_memory_db().await;
    let id = connected(&db).await;

    let first = save_tool_snapshot(&db.conn, &id, &[tool("a", "A"), tool("b", "B")])
        .await
        .unwrap();
    assert_eq!(first.added, names(&["a", "b"]));
    assert!(first.changed.is_empty() && first.removed.is_empty());
    assert_eq!(
        tools(&db.conn, &id).await.unwrap(),
        [tool("a", "A"), tool("b", "B")]
    );

    let same = save_tool_snapshot(&db.conn, &id, &[tool("b", "B"), tool("a", "A")])
        .await
        .unwrap();
    assert!(same.is_empty(), "{same:?}");

    let next = save_tool_snapshot(&db.conn, &id, &[tool("a", "Deletes A"), tool("c", "C")])
        .await
        .unwrap();
    assert_eq!(
        next,
        SnapshotChanges {
            added: names(&["c"]),
            changed: names(&["a"]),
            removed: names(&["b"]),
        }
    );
    assert_eq!(
        tools(&db.conn, &id).await.unwrap(),
        [tool("a", "Deletes A"), tool("c", "C")]
    );

    // A removed tool that comes back is new again, whatever its hash.
    let back = save_tool_snapshot(&db.conn, &id, &[tool("a", "Deletes A"), tool("b", "B2")])
        .await
        .unwrap();
    assert_eq!(back.added, names(&["b"]));
    assert_eq!(back.removed, names(&["c"]));
    assert!(back.changed.is_empty());
}

#[tokio::test]
async fn snapshots_are_per_connector_and_go_with_it() {
    let db = fresh_in_memory_db().await;
    let one = connected(&db).await;
    let def = stored(&db, "Other").await;
    let two = create_connector(&db.conn, &def, "Work", CredentialStore::Keychain)
        .await
        .unwrap()
        .id;
    save_tool_snapshot(&db.conn, &one, &[tool("a", "A")])
        .await
        .unwrap();
    save_tool_snapshot(&db.conn, &two, &[tool("a", "Other A")])
        .await
        .unwrap();
    assert_eq!(tools(&db.conn, &one).await.unwrap(), [tool("a", "A")]);

    crate::db::entities::connector::Entity::delete_by_id(one.clone())
        .exec(&db.conn)
        .await
        .unwrap();
    assert!(tools(&db.conn, &one).await.unwrap().is_empty());
    assert_eq!(tools(&db.conn, &two).await.unwrap(), [tool("a", "Other A")]);
}

/// The names of connector `id`'s tools that are on.
async fn on(db: &crate::db::AppDatabase, id: &str) -> Vec<String> {
    super::listed(&db.conn, id)
        .await
        .unwrap()
        .into_iter()
        .filter(|t| t.enabled)
        .map(|t| t.tool.name)
        .collect()
}

/// About 1,500 token-equivalents.
fn big(name: &str) -> ToolDefinition {
    tool(name, &"x".repeat(6_000))
}

#[tokio::test]
async fn a_first_listing_turns_on_what_fits_and_later_tools_start_off() {
    let db = fresh_in_memory_db().await;
    let id = connected(&db).await;
    assert_eq!(
        connector(&db.conn, &id).await.unwrap().unwrap().tool_budget,
        4_000
    );
    save_tool_snapshot(&db.conn, &id, &[big("c"), big("a"), big("b")])
        .await
        .unwrap();
    assert_eq!(on(&db, &id).await, ["a", "b"], "the third doesn't fit");

    // A tool added later starts off; a changed one keeps its switch.
    let mut a = big("a");
    a.description = Some("y".repeat(6_000));
    save_tool_snapshot(&db.conn, &id, &[a, big("b"), big("c"), tool("d", "Small")])
        .await
        .unwrap();
    assert_eq!(on(&db, &id).await, ["a", "b"]);
}

#[tokio::test]
async fn a_tool_is_turned_on_only_if_it_fits_in_the_limit() {
    let db = fresh_in_memory_db().await;
    let id = connected(&db).await;
    save_tool_snapshot(&db.conn, &id, &[big("a"), big("b"), big("c")])
        .await
        .unwrap();
    let listed = super::listed(&db.conn, &id).await.unwrap();
    let used = super::used(&listed);
    let err = super::set_tool_enabled(&db.conn, &id, "c", true)
        .await
        .unwrap_err();
    let StoreError::OverBudget {
        needs,
        left,
        budget,
    } = err
    else {
        panic!("over the limit: {err}");
    };
    assert_eq!(
        (needs, left, budget),
        (listed[2].estimate, 4_000 - used, 4_000)
    );

    // Either turn another off, or raise the limit.
    super::set_tool_enabled(&db.conn, &id, "a", false)
        .await
        .unwrap();
    super::set_tool_enabled(&db.conn, &id, "c", true)
        .await
        .unwrap();
    assert_eq!(on(&db, &id).await, ["b", "c"]);
    super::set_tool_budget(&db.conn, &id, 6_000).await.unwrap();
    super::set_tool_enabled(&db.conn, &id, "a", true)
        .await
        .unwrap();
    assert_eq!(on(&db, &id).await, ["a", "b", "c"]);

    assert!(matches!(
        super::set_tool_enabled(&db.conn, &id, "nope", true).await,
        Err(StoreError::ToolNotFound(_))
    ));
}

#[tokio::test]
async fn a_limit_stays_in_range_and_never_below_what_is_on() {
    let db = fresh_in_memory_db().await;
    let id = connected(&db).await;
    save_tool_snapshot(&db.conn, &id, &[big("a"), big("b")])
        .await
        .unwrap();
    for budget in [999, 100_001] {
        assert!(matches!(
            super::set_tool_budget(&db.conn, &id, budget).await,
            Err(StoreError::BudgetOutOfRange(_))
        ));
    }
    assert!(matches!(
        super::set_tool_budget(&db.conn, &id, 1_000).await,
        Err(StoreError::BudgetBelowUse { .. })
    ));
    // Past the steps the desktop offers, for a heavy server of one's own.
    let set = super::set_tool_budget(&db.conn, &id, 100_000)
        .await
        .unwrap();
    assert_eq!(set.tool_budget, 100_000);
}

fn discovered(origin: &str, purpose: Purpose, credentials: bool) -> Endpoint {
    Endpoint {
        origin: origin.into(),
        purpose,
        credentials,
    }
}

#[tokio::test]
async fn discovered_origins_replace_the_earlier_ones() {
    let db = fresh_in_memory_db().await;
    let def_id = stored(&db, "Linear").await;
    let made = create_connector(&db.conn, &def_id, "Work", CredentialStore::Keychain)
        .await
        .unwrap();

    save_discovered_endpoints(
        &db.conn,
        &made.id,
        &[
            discovered("https://auth.linear.app", Purpose::OauthMetadata, false),
            discovered("https://auth.linear.app", Purpose::Authorize, false),
            discovered("https://api.linear.app", Purpose::OauthToken, true),
        ],
    )
    .await
    .unwrap();
    let rules = endpoint_rules(&db.conn, &made.id).await.unwrap();
    assert_eq!(rules.len(), 4, "the definition's, and three found");
    let auth = url::Url::parse("https://auth.linear.app/.well-known/x").unwrap();
    assert!(rules.iter().any(|rule| rule.matches(&auth)));

    // A later sign-in finds a different server: the first one's origins go.
    save_discovered_endpoints(
        &db.conn,
        &made.id,
        &[discovered(
            "https://login.other.app",
            Purpose::OauthMetadata,
            false,
        )],
    )
    .await
    .unwrap();
    let rules = endpoint_rules(&db.conn, &made.id).await.unwrap();
    assert_eq!(rules.len(), 2);
    assert!(!rules.iter().any(|rule| rule.matches(&auth)));
    let def = definition(&db.conn, &def_id).await.unwrap().unwrap();
    assert_eq!(
        rules[0],
        def.endpoint_rules().unwrap()[0],
        "the definition's stays"
    );

    // Nothing found: only the definition's.
    save_discovered_endpoints(&db.conn, &made.id, &[])
        .await
        .unwrap();
    assert_eq!(endpoint_rules(&db.conn, &made.id).await.unwrap().len(), 1);
}

#[tokio::test]
async fn discovery_cannot_add_anything_but_sign_in_endpoints() {
    let db = fresh_in_memory_db().await;
    let def_id = stored(&db, "Linear").await;
    let made = create_connector(&db.conn, &def_id, "Work", CredentialStore::Keychain)
        .await
        .unwrap();
    for bad in [
        discovered("https://evil.example", Purpose::Mcp, true),
        discovered("https://evil.example", Purpose::Api, true),
        // A public connector's rules are https and never a private address.
        discovered("http://auth.example", Purpose::OauthMetadata, false),
        discovered("https://10.0.0.5", Purpose::OauthMetadata, false),
    ] {
        let good = discovered("https://auth.linear.app", Purpose::OauthMetadata, false);
        let result = save_discovered_endpoints(&db.conn, &made.id, &[good, bad.clone()]).await;
        assert!(result.is_err(), "{bad:?}");
        assert_eq!(
            endpoint_rules(&db.conn, &made.id).await.unwrap().len(),
            1,
            "{bad:?}: nothing was written"
        );
    }
    let err = save_discovered_endpoints(&db.conn, "missing", &[])
        .await
        .unwrap_err();
    assert!(matches!(err, StoreError::ConnectorNotFound(_)), "{err:?}");
}

#[tokio::test]
async fn a_connector_with_no_key_switches_to_signing_in_in_place() {
    let db = fresh_in_memory_db().await;
    let input = |auth| UserConnector {
        name: "Fake".into(),
        url: "https://mcp.example.com/mcp".into(),
        auth,
        network: NetworkClass::Public,
    };
    let keyless = from_user(input(UserAuth::None), chrono::Utc::now()).unwrap();
    save_definition(&db.conn, &keyless).await.unwrap();
    let made = create_connector(&db.conn, &keyless.id, "Work", CredentialStore::Keychain)
        .await
        .unwrap();
    let rule = |credentials| {
        EndpointRule::new("https://mcp.example.com", credentials, NetworkClass::Public).unwrap()
    };
    assert_eq!(
        endpoint_rules(&db.conn, &made.id).await.unwrap(),
        [rule(false)]
    );

    switch_to_oauth(&db.conn, &made.id).await.unwrap();
    let now = connector(&db.conn, &made.id).await.unwrap().unwrap();
    let def = definition(&db.conn, &keyless.id).await.unwrap().unwrap();
    assert!(matches!(def.auth, Auth::Oauth { .. }));
    // The same connector, confirmed as it is now, its endpoint taking the token.
    assert_eq!((&now.id, &now.slug), (&made.id, &made.slug));
    assert_eq!(now.definition_hash, def.hash());
    assert_ne!(now.definition_hash, made.definition_hash);
    assert_eq!(
        endpoint_rules(&db.conn, &made.id).await.unwrap(),
        [rule(true)]
    );
    // Again changes nothing.
    switch_to_oauth(&db.conn, &made.id).await.unwrap();
    assert_eq!(
        connector(&db.conn, &made.id)
            .await
            .unwrap()
            .unwrap()
            .definition_hash,
        def.hash()
    );

    // One that takes a key isn't switched, and one another connector uses isn't either.
    let keyed = from_user(input(UserAuth::Bearer), chrono::Utc::now()).unwrap();
    save_definition(&db.conn, &keyed).await.unwrap();
    let key = create_connector(&db.conn, &keyed.id, "Work", CredentialStore::Keychain)
        .await
        .unwrap();
    assert!(switch_to_oauth(&db.conn, &key.id).await.is_err());
    let shared = from_user(input(UserAuth::None), chrono::Utc::now()).unwrap();
    save_definition(&db.conn, &shared).await.unwrap();
    for label in ["One", "Two"] {
        create_connector(&db.conn, &shared.id, label, CredentialStore::Keychain)
            .await
            .unwrap();
    }
    let one = connectors(&db.conn)
        .await
        .unwrap()
        .into_iter()
        .find(|c| c.label == "One")
        .unwrap();
    assert!(switch_to_oauth(&db.conn, &one.id).await.is_err());
    assert!(matches!(
        definition(&db.conn, &shared.id)
            .await
            .unwrap()
            .unwrap()
            .auth,
        Auth::None
    ));
}

/// A local connector, made from a stored npm definition that lists no
/// endpoint.
async fn local(db: &crate::db::AppDatabase) -> String {
    let mut def = user_definition("https://mcp.linear.app/mcp");
    def.id = "notes".into();
    def.runtime = Runtime::McpStdio(StdioRuntime {
        package: Package::Npm {
            name: "notes-server".into(),
            version: "1.0.0".into(),
            integrity: format!("sha512-{}", BASE64.encode([1u8; 64])),
        },
        bin: None,
        args: vec!["{folder:notes}".into()],
        env: Vec::new(),
        state_scope: StateScope::Session,
    });
    def.auth = Auth::None;
    def.security.endpoints = Vec::new();
    def.security.filesystem = vec![FolderSlot {
        name: "notes".into(),
        write: true,
    }];
    save_definition(&db.conn, &def).await.unwrap();
    create_connector(&db.conn, &def.id, "Notes", CredentialStore::Keychain)
        .await
        .unwrap()
        .id
}

#[tokio::test]
async fn folders_are_per_connector_and_replaced_whole() {
    let db = fresh_in_memory_db().await;
    let id = local(&db).await;
    assert_eq!(folders(&db.conn, &id).await.unwrap(), []);

    let notes = ("notes".to_string(), PathBuf::from("/tmp/notes"), true);
    let docs = ("docs".to_string(), PathBuf::from("/tmp/docs"), false);
    set_folders(&db.conn, &id, &[notes.clone(), docs])
        .await
        .unwrap();
    assert_eq!(
        folders(&db.conn, &id).await.unwrap(),
        [
            ApprovedFolder {
                name: "docs".into(),
                path: "/tmp/docs".into(),
                write: false
            },
            ApprovedFolder {
                name: "notes".into(),
                path: "/tmp/notes".into(),
                write: true
            },
        ]
    );
    // Setting again replaces them all.
    let moved = ("notes".to_string(), PathBuf::from("/tmp/moved"), false);
    set_folders(&db.conn, &id, &[moved]).await.unwrap();
    let now = folders(&db.conn, &id).await.unwrap();
    assert_eq!(
        (now.len(), now[0].path.as_path()),
        (1, Path::new("/tmp/moved"))
    );
    // A slot named twice stores nothing.
    assert!(set_folders(&db.conn, &id, &[notes.clone(), notes])
        .await
        .is_err());
    assert_eq!(folders(&db.conn, &id).await.unwrap().len(), 1);
    let err = set_folders(&db.conn, "nobody", &[]).await.unwrap_err();
    assert!(matches!(err, StoreError::ConnectorNotFound(_)), "{err:?}");
}

#[tokio::test]
async fn blocked_host_counts_up() {
    let db = fresh_in_memory_db().await;
    let id = local(&db).await;
    assert_eq!(blocked_hosts(&db.conn, &id).await.unwrap(), []);

    record_blocked(&db.conn, &id, "https://api.github.com")
        .await
        .unwrap();
    record_blocked(&db.conn, &id, "https://example.org:8443")
        .await
        .unwrap();
    // The default port is the same origin.
    record_blocked(&db.conn, &id, "https://api.github.com:443")
        .await
        .unwrap();
    let blocked = blocked_hosts(&db.conn, &id).await.unwrap();
    let seen: Vec<_> = blocked
        .iter()
        .map(|b| (b.origin.as_str(), b.count))
        .collect();
    // The latest first.
    assert_eq!(
        seen,
        [
            ("https://api.github.com", 2),
            ("https://example.org:8443", 1)
        ]
    );
    assert!(blocked[0].last_at >= blocked[1].last_at);
    assert!(record_blocked(&db.conn, &id, "not an origin")
        .await
        .is_err());
}

#[tokio::test]
async fn a_server_that_tries_many_hosts_keeps_only_the_latest() {
    let db = fresh_in_memory_db().await;
    let id = local(&db).await;
    for n in 0..MAX_BLOCKED_HOSTS + 5 {
        record_blocked(&db.conn, &id, &format!("https://h{n}.example"))
            .await
            .unwrap();
    }
    let blocked = blocked_hosts(&db.conn, &id).await.unwrap();
    assert_eq!(blocked.len(), MAX_BLOCKED_HOSTS);
    assert_eq!(
        blocked[0].origin,
        format!("https://h{}.example", MAX_BLOCKED_HOSTS + 4)
    );
}

#[tokio::test]
async fn allowed_host_is_an_endpoint_rule() {
    let db = fresh_in_memory_db().await;
    let id = local(&db).await;
    assert_eq!(endpoint_rules(&db.conn, &id).await.unwrap(), []);
    record_blocked(&db.conn, &id, "https://api.github.com")
        .await
        .unwrap();

    allow_endpoint(&db.conn, &id, "https://api.github.com:443")
        .await
        .unwrap();
    // Twice is once; the host is no longer blocked.
    allow_endpoint(&db.conn, &id, "https://api.github.com")
        .await
        .unwrap();
    let rules = endpoint_rules(&db.conn, &id).await.unwrap();
    assert_eq!(
        rules,
        [EndpointRule::new("https://api.github.com", false, NetworkClass::Public).unwrap()]
    );
    assert_eq!(blocked_hosts(&db.conn, &id).await.unwrap(), []);

    assert_eq!(
        allowed_hosts(&db.conn, &id).await.unwrap(),
        ["https://api.github.com"]
    );

    // A local connector's server reaches what the user allowed.
    assert_eq!(service_rules(&db.conn, &id).await.unwrap(), rules);

    // A private address needs a local connector.
    let err = allow_endpoint(&db.conn, &id, "http://127.0.0.1:9")
        .await
        .unwrap_err();
    assert!(matches!(err, StoreError::Definition(_)), "{err:?}");
    // A remote connector's allowed host is for its MCP Apps alone: its
    // server's own requests never go there.
    let remote = {
        let def_id = stored(&db, "Linear").await;
        create_connector(&db.conn, &def_id, "Work", CredentialStore::Keychain)
            .await
            .unwrap()
            .id
    };
    let own = endpoint_rules(&db.conn, &remote).await.unwrap();
    allow_endpoint(&db.conn, &remote, "https://esm.sh")
        .await
        .unwrap();
    assert_eq!(
        allowed_hosts(&db.conn, &remote).await.unwrap(),
        ["https://esm.sh"]
    );
    assert_eq!(endpoint_rules(&db.conn, &remote).await.unwrap().len(), 2);
    assert_eq!(service_rules(&db.conn, &remote).await.unwrap(), own);
    remove_allowed(&db.conn, &remote, "https://esm.sh")
        .await
        .unwrap();

    remove_allowed(&db.conn, &id, "https://api.github.com")
        .await
        .unwrap();
    assert_eq!(endpoint_rules(&db.conn, &id).await.unwrap(), []);
    assert!(allowed_hosts(&db.conn, &id).await.unwrap().is_empty());
    // Only what the user allowed can be removed this way.
    remove_allowed(&db.conn, &remote, "https://mcp.linear.app")
        .await
        .unwrap();
    assert_eq!(endpoint_rules(&db.conn, &remote).await.unwrap().len(), 1);
}

#[tokio::test]
async fn lock_round_trips() {
    let db = fresh_in_memory_db().await;
    let id = local(&db).await;
    assert_eq!(lock(&db.conn, &id).await.unwrap(), None);

    save_lock(&db.conn, &id, "{\"lockfileVersion\":3}")
        .await
        .unwrap();
    let saved = lock(&db.conn, &id).await.unwrap().unwrap();
    assert_eq!(saved.text, "{\"lockfileVersion\":3}");
    assert!(saved.sha256.starts_with("sha256:") && saved.sha256.len() == 7 + 64);
    // A new install replaces it.
    save_lock(&db.conn, &id, "second").await.unwrap();
    let second = lock(&db.conn, &id).await.unwrap().unwrap();
    assert_eq!(second.text, "second");
    assert_ne!(second.sha256, saved.sha256);

    // One edited behind the Host's back is refused, not installed from.
    connector_install::ActiveModel {
        connector_id: Set(id.clone()),
        lock_text: Set("tampered".into()),
        ..Default::default()
    }
    .update(&db.conn)
    .await
    .unwrap();
    let err = lock(&db.conn, &id).await.unwrap_err();
    assert!(matches!(err, StoreError::Corrupt(_)), "{err:?}");
}

#[tokio::test]
async fn files_wiped_is_a_recorded_revocation_step() {
    let db = fresh_in_memory_db().await;
    let id = local(&db).await;
    let done = [RevocationStep::Stopped, RevocationStep::FilesWiped];
    record_revocation(&db.conn, &id, &done, None).await.unwrap();
    let read = connector(&db.conn, &id).await.unwrap().unwrap();
    assert_eq!(read.revocation, done);
    assert_eq!(
        serde_json::to_value(RevocationStep::FilesWiped).unwrap(),
        "files_wiped"
    );
}
