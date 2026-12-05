use std::path::{Path, PathBuf};
use std::sync::Arc;

use sacp::schema::{McpServer, McpServerStdio};

use super::{end, inject};
use crate::acp::connection::DelegationInjection;
use crate::acp::connection::{test_delegation_injection, TestAllAgentsAvailable};
use crate::connectors::credentials::MemorySecrets;
use crate::connectors::definition::{from_user, UserAuth, UserConnector};
use crate::connectors::egress::{NetworkClass, SystemResolver};
use crate::connectors::grants::{self, Fallback, Scope};
use crate::connectors::runtime::{Connectors, McpFactory};
use crate::connectors::store::{self, ConnectorStatus, CredentialStore};
use crate::connectors::upstream::ToolDefinition;
use crate::db::AppDatabase;
use crate::models::agent::AgentType;

fn binary() -> Option<PathBuf> {
    Some(PathBuf::from("/opt/zwiim/zwiim-mcp"))
}

fn injection() -> DelegationInjection {
    test_delegation_injection(Arc::new(TestAllAgentsAvailable))
}

/// An active connector with one tool that every session may ask to use,
/// on the Host's connectors given to `injection`. Returns its id and slug.
async fn granted(injection: &DelegationInjection) -> (String, String) {
    let (_, id, slug, _) = granted_in(injection).await;
    (id, slug)
}

/// As [`granted`], also returning the database and the grant's id.
async fn granted_in(injection: &DelegationInjection) -> (AppDatabase, String, String, i32) {
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let def = from_user(
        UserConnector {
            name: "Fake".into(),
            url: "http://127.0.0.1:9/mcp".into(),
            auth: UserAuth::Bearer,
            network: NetworkClass::Local,
        },
        chrono::Utc::now(),
    )
    .unwrap();
    store::save_definition(&db.conn, &def).await.unwrap();
    let connector = store::create_connector(&db.conn, &def.id, "Work", CredentialStore::Keychain)
        .await
        .unwrap();
    store::set_status(&db.conn, &connector.id, ConnectorStatus::Active, None)
        .await
        .unwrap();
    let echo = ToolDefinition {
        name: "echo".into(),
        title: None,
        description: None,
        input_schema: serde_json::json!({ "type": "object" }),
        output_schema: None,
        annotations: None,
        ui: None,
    };
    store::save_tool_snapshot(&db.conn, &connector.id, &[echo])
        .await
        .unwrap();
    let grant = grants::set_grant(
        &db.conn,
        &connector.id,
        Scope::default(),
        Fallback::Ask,
        Fallback::Ask,
    )
    .await
    .unwrap()
    .id;
    let connectors = Connectors::new(
        db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        Arc::new(MemorySecrets::default()),
    );
    assert!(injection.connectors.set(Arc::new(connectors)).is_ok());
    (db, connector.id, connector.slug, grant)
}

fn stdio(server: &McpServer) -> &McpServerStdio {
    match server {
        McpServer::Stdio(s) => s,
        other => panic!("a stdio server, not {other:?}"),
    }
}

fn token_of(server: &McpServerStdio) -> String {
    let at = server.args.iter().position(|a| a == "--token").unwrap();
    server.args[at + 1].clone()
}

#[tokio::test]
async fn a_session_gets_one_proxy_per_connector_it_may_use() {
    let injection = injection();
    let (id, slug) = granted(&injection).await;
    let mut servers = Vec::new();
    let injected = launch(&injection, &mut servers, false, binary).await;
    assert_eq!(injected, [slug.clone()]);
    let [server] = &servers[..] else {
        panic!("one proxy: {servers:?}");
    };
    let server = stdio(server);
    assert_eq!(server.name, slug);
    assert_eq!(server.command, PathBuf::from("/opt/zwiim/zwiim-mcp"));
    assert!(server.args.iter().any(|a| a == "--connector"));

    let token = token_of(server);
    let entry = injection.tokens.lookup(&token).await.expect("registered");
    assert_eq!(entry.parent_connection_id, "c1");
    assert_eq!(entry.connector.as_deref(), Some(id.as_str()));
    assert!(entry.engine.is_none());

    end(&injection, "c1").await;
    assert!(
        injection.tokens.lookup(&token).await.is_none(),
        "the token goes with the agent connection"
    );
}

/// The proxies a Codex session outside every workspace gets.
async fn launch(
    injection: &DelegationInjection,
    servers: &mut Vec<McpServer>,
    engine: bool,
    locate: fn() -> Option<PathBuf>,
) -> Vec<String> {
    launch_as(injection, servers, "c1", engine, locate).await
}

/// As [`launch`], on agent connection `connection`.
async fn launch_as(
    injection: &DelegationInjection,
    servers: &mut Vec<McpServer>,
    connection: &str,
    engine: bool,
    locate: fn() -> Option<PathBuf>,
) -> Vec<String> {
    inject(
        servers,
        injection,
        connection,
        Path::new("/nowhere"),
        AgentType::Codex,
        engine,
        locate,
    )
    .await
}

#[tokio::test]
async fn some_sessions_get_no_proxies() {
    let injection = injection();
    let mut servers = Vec::new();
    assert!(
        launch(&injection, &mut servers, false, binary)
            .await
            .is_empty(),
        "the Host's connectors aren't made yet"
    );
    granted(&injection).await;
    assert!(
        launch(&injection, &mut servers, true, binary)
            .await
            .is_empty(),
        "engine sessions"
    );
    assert!(
        launch(&injection, &mut servers, false, || None)
            .await
            .is_empty(),
        "no zwiim-mcp binary"
    );
    assert!(servers.is_empty());
}

#[tokio::test]
async fn a_users_own_server_of_the_same_name_keeps_it() {
    let injection = injection();
    let (_, slug) = granted(&injection).await;
    let mut servers = vec![McpServer::Stdio(McpServerStdio::new(
        slug.clone(),
        "/usr/bin/true",
    ))];
    let injected = launch(&injection, &mut servers, false, binary).await;
    assert!(injected.is_empty());
    assert_eq!(servers.len(), 1);
    assert_eq!(stdio(&servers[0]).command, PathBuf::from("/usr/bin/true"));
}

#[tokio::test]
async fn a_session_launched_again_after_an_idle_sweep_gets_fresh_tokens_and_current_grants() {
    // `session/load` and `session/resume` start a new agent connection, and
    // its launch builds the proxies again; the ended one's tokens are gone.
    let injection = injection();
    let (db, _, slug, grant) = granted_in(&injection).await;
    let mut before = Vec::new();
    launch_as(&injection, &mut before, "c1", false, binary).await;
    let old = token_of(stdio(&before[0]));
    end(&injection, "c1").await;

    let mut again = Vec::new();
    assert_eq!(
        launch_as(&injection, &mut again, "c2", false, binary).await,
        [slug]
    );
    let fresh = token_of(stdio(&again[0]));
    assert_ne!(fresh, old);
    assert!(injection.tokens.lookup(&old).await.is_none());
    let entry = injection.tokens.lookup(&fresh).await.expect("registered");
    assert_eq!(entry.parent_connection_id, "c2");

    // Its grant removed while it was swept, the next launch offers nothing.
    end(&injection, "c2").await;
    grants::remove_grant(&db.conn, grant).await.unwrap();
    let mut after = Vec::new();
    assert!(launch_as(&injection, &mut after, "c3", false, binary)
        .await
        .is_empty());
    assert!(after.is_empty());
}
