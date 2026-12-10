//! Validating connectors against the fake MCP server over real HTTP,
//! through the stored records, the credential store and egress.

use std::collections::HashMap;
use std::sync::Arc;

use super::{Connectors, McpFactory, OpenScope, UpstreamFactory, ValidateError};
use crate::connectors::credentials::{save_secrets, MemorySecrets, StaticSource};
use crate::connectors::definition::{
    from_user, Package, Runtime, StateScope, StdioRuntime, UserAuth, UserConnector,
};
use crate::connectors::egress::{NetworkClass, SystemResolver};
use crate::connectors::fake_mcp::{tool, Era, FakeMcp, HttpServer};
use crate::connectors::store::{
    self, create_connector, record_revocation, save_definition, ConnectorStatus, CredentialStore,
    RevocationStep,
};
use crate::connectors::upstream::{ConnectorError, ShutdownReason};
use crate::db::test_helpers::fresh_in_memory_db;
use crate::db::AppDatabase;
use sea_orm::EntityTrait;

mod create;
mod live;
pub(super) mod oauth;
mod stdio;

pub(super) struct Setup {
    pub(super) db: AppDatabase,
    pub(super) secrets: Arc<MemorySecrets>,
    pub(super) connectors: Connectors,
    pub(super) connector: String,
    _server: Option<HttpServer>,
}

impl Setup {
    /// A setup with no server of its own.
    pub(super) fn new(
        db: AppDatabase,
        secrets: Arc<MemorySecrets>,
        connectors: Connectors,
        connector: String,
    ) -> Self {
        Self {
            db,
            secrets,
            connectors,
            connector,
            _server: None,
        }
    }
}

/// A stored connector to `url` with bearer key `key` saved, if any.
pub(super) async fn setup_at(url: &str, key: Option<&str>) -> Setup {
    setup_with(url, UserAuth::Bearer, key).await
}

/// A stored connector to `url` taking `auth`, with `key` saved, if any.
pub(super) async fn setup_with(url: &str, auth: UserAuth, key: Option<&str>) -> Setup {
    let db = fresh_in_memory_db().await;
    let input = UserConnector {
        name: "Fake".into(),
        url: url.into(),
        auth,
        network: NetworkClass::Local,
    };
    let def = from_user(input, chrono::Utc::now()).unwrap();
    save_definition(&db.conn, &def).await.unwrap();
    let connector = create_connector(&db.conn, &def.id, "Work", CredentialStore::Keychain)
        .await
        .unwrap()
        .id;
    let secrets = Arc::new(MemorySecrets::default());
    if let Some(key) = key {
        let values = HashMap::from([("api_key".to_string(), key.to_string())]);
        save_secrets(&*secrets, &connector, &def.auth, &values).unwrap();
    }
    let connectors = Connectors::new(
        db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        secrets.clone(),
    );
    Setup {
        db,
        secrets,
        connectors,
        connector,
        _server: None,
    }
}

pub(super) async fn setup(fake: &FakeMcp) -> Setup {
    let server = fake.serve_http().await;
    let mut setup = setup_at(&server.url(), Some("k3y")).await;
    setup._server = Some(server);
    setup
}

async fn status(setup: &Setup) -> (ConnectorStatus, Option<String>) {
    let c = store::connector(&setup.db.conn, &setup.connector)
        .await
        .unwrap()
        .unwrap();
    (c.status, c.last_error)
}

#[tokio::test]
async fn validating_lists_and_records_the_tools_and_activates_the_connector() {
    for era in [Era::Modern, Era::Legacy("2025-06-18")] {
        let fake = FakeMcp::new(era);
        let setup = setup(&fake).await;
        let changes = setup.connectors.validate(&setup.connector).await.unwrap();
        assert_eq!(changes.added, ["echo"], "{era:?}");
        assert_eq!(status(&setup).await, (ConnectorStatus::Active, None));
        let tools = store::tools(&setup.db.conn, &setup.connector)
            .await
            .unwrap();
        assert_eq!(tools[0].name, "echo");
        // The key went out as the definition says, to the server's origin.
        let sent = fake.received();
        assert!(sent
            .iter()
            .all(|r| r.header("authorization") == Some("Bearer k3y")));
    }
}

#[tokio::test]
async fn a_key_for_a_custom_header_goes_out_as_typed_in_that_header() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let auth = UserAuth::Header {
        header: "X-Api-Key".into(),
    };
    let mut setup = setup_with(&server.url(), auth, Some("Token k3y")).await;
    setup._server = Some(server);
    setup.connectors.validate(&setup.connector).await.unwrap();
    assert_eq!(status(&setup).await, (ConnectorStatus::Active, None));
    let sent = fake.received();
    assert!(!sent.is_empty());
    assert!(
        sent.iter()
            .all(|r| r.header("x-api-key") == Some("Token k3y")
                && r.header("authorization").is_none())
    );
}

#[tokio::test]
async fn validating_again_reconnects_and_reports_changes() {
    // Legacy over HTTP without a GET stream: nothing reports the change but
    // the validation.
    let fake = FakeMcp::new(Era::Legacy("2025-06-18"));
    let setup = setup(&fake).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    fake.set_tools(vec![tool("search", "Searches")]);
    let changes = setup.connectors.validate(&setup.connector).await.unwrap();
    assert_eq!(changes.added, ["search"]);
    assert_eq!(changes.removed, ["echo"]);
    let handshakes = fake
        .received_methods()
        .iter()
        .filter(|m| *m == "initialize")
        .count();
    assert!(handshakes >= 2, "one connection per validation");
}

#[tokio::test]
async fn an_unreachable_service_marks_the_connector_failed() {
    // A port nothing listens on: bind, note it, close.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let setup = setup_at(&format!("http://127.0.0.1:{port}/mcp"), Some("k3y")).await;
    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "connection_failed", "{err}");
    let (state, message) = status(&setup).await;
    assert_eq!(state, ConnectorStatus::Error);
    assert!(!message.unwrap().contains("k3y"));
    assert!(store::tools(&setup.db.conn, &setup.connector)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_refused_key_asks_for_a_new_one_and_a_good_one_activates_it() {
    for code in [http::StatusCode::UNAUTHORIZED, http::StatusCode::FORBIDDEN] {
        for era in [Era::Modern, Era::Legacy("2025-06-18")] {
            let fake = FakeMcp::new(era);
            let server = fake.serve_http().await;
            server.refuse_with(Some(code));
            let setup = setup_at(&server.url(), Some("k3y")).await;
            let err = setup
                .connectors
                .validate(&setup.connector)
                .await
                .unwrap_err();
            assert!(
                matches!(err, ValidateError::KeyRefused),
                "{code} {era:?}: {err}"
            );
            assert_eq!(err.code(), "connection_failed");
            assert_eq!(
                status(&setup).await,
                (
                    ConnectorStatus::NeedsReauth,
                    Some("the service refused the key".into())
                )
            );

            server.refuse_with(None);
            setup.connectors.validate(&setup.connector).await.unwrap();
            assert_eq!(status(&setup).await, (ConnectorStatus::Active, None));
        }
    }
}

#[tokio::test]
async fn a_sign_in_challenge_says_so_without_a_key_and_is_a_refused_key_with_one() {
    const OAUTH: &str = r#"Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp""#;
    for era in [Era::Modern, Era::Legacy("2025-06-18")] {
        let fake = FakeMcp::new(era);
        let server = fake.serve_http().await;
        server.challenge_with(OAUTH);

        let keyless = setup_with(&server.url(), UserAuth::None, None).await;
        let err = keyless
            .connectors
            .validate(&keyless.connector)
            .await
            .unwrap_err();
        assert_eq!(err.code(), "connection_failed", "{era:?}: {err}");
        assert_eq!(
            status(&keyless).await,
            (
                ConnectorStatus::NeedsReauth,
                Some("The service needs a sign-in".into())
            ),
            "{era:?}"
        );

        let keyed = setup_at(&server.url(), Some("k3y")).await;
        let err = keyed
            .connectors
            .validate(&keyed.connector)
            .await
            .unwrap_err();
        assert!(matches!(err, ValidateError::KeyRefused), "{era:?}: {err}");
        assert_eq!(status(&keyed).await.0, ConnectorStatus::NeedsReauth);
    }
}

#[tokio::test]
async fn a_service_that_refuses_a_connector_with_no_key_is_one_it_cannot_connect_to() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    server.challenge_with(r#"Bearer realm="mcp""#);
    let keyless = setup_with(&server.url(), UserAuth::None, None).await;
    keyless
        .connectors
        .validate(&keyless.connector)
        .await
        .unwrap_err();
    // There is no key to replace and no sign-in on offer.
    assert_eq!(
        status(&keyless).await,
        (
            ConnectorStatus::Error,
            Some("The service refused the request, and this connector sends no key".into())
        )
    );
}

#[tokio::test]
async fn a_missing_key_fails_the_connector_and_a_locked_store_changes_nothing() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let missing = setup_at(&server.url(), None).await;
    let err = missing
        .connectors
        .validate(&missing.connector)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "credential_missing");
    assert_eq!(status(&missing).await.0, ConnectorStatus::Error);

    let locked = setup_at(&server.url(), Some("k3y")).await;
    let broken = Connectors::new(
        locked.db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        Arc::new(MemorySecrets {
            broken: true.into(),
            ..Default::default()
        }),
    );
    let err = broken.validate(&locked.connector).await.unwrap_err();
    assert_eq!(err.code(), "credential_store_unavailable");
    assert_eq!(status(&locked).await, (ConnectorStatus::Validating, None));
    assert!(fake.received().is_empty(), "nothing was sent");
}

#[tokio::test]
async fn a_changed_definition_must_be_confirmed_before_anything_is_sent() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = setup(&fake).await;
    let conn = store::connector(&setup.db.conn, &setup.connector)
        .await
        .unwrap()
        .unwrap();
    let mut def = store::definition(&setup.db.conn, &conn.definition_id)
        .await
        .unwrap()
        .unwrap();
    let Runtime::McpHttp { url, .. } = &def.runtime else {
        unreachable!()
    };
    def.runtime = Runtime::McpHttp {
        url: format!("{url}/v2"),
        protocol: None,
    };
    save_definition(&setup.db.conn, &def).await.unwrap();

    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert!(matches!(err, ValidateError::DefinitionChanged), "{err}");
    assert!(fake.received().is_empty());
}

#[tokio::test]
async fn a_revoked_or_blocked_connector_is_never_contacted() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = setup(&fake).await;
    setup
        .connectors
        .runtime(&setup.connector)
        .shutdown_all(ShutdownReason::Revoked)
        .await;
    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "connector_unavailable");

    let other = setup_at("http://127.0.0.1:9/mcp", Some("k")).await;
    for status in [ConnectorStatus::Revoking, ConnectorStatus::Revoked] {
        store::set_status(&other.db.conn, &other.connector, status, None)
            .await
            .unwrap();
        let err = other
            .connectors
            .validate(&other.connector)
            .await
            .unwrap_err();
        assert_eq!(err.code(), "connector_unavailable");
    }
    assert!(fake.received().is_empty());
}

/// A local server with nothing to run it in: no sandbox, or no Host support.
#[tokio::test]
async fn without_a_sandbox_a_local_server_is_refused_by_name() {
    let setup = setup_at("http://127.0.0.1:9/mcp", None).await;
    let conn = store::connector(&setup.db.conn, &setup.connector)
        .await
        .unwrap()
        .unwrap();
    let mut def = store::definition(&setup.db.conn, &conn.definition_id)
        .await
        .unwrap()
        .unwrap();
    def.runtime = Runtime::McpStdio(StdioRuntime {
        package: Package::Npm {
            name: "x".into(),
            version: "1.0.0".into(),
            integrity: String::new(),
        },
        bin: None,
        args: Vec::new(),
        env: Vec::new(),
        state_scope: StateScope::Session,
    });
    let factory = McpFactory::new(Arc::new(SystemResolver), None);
    let err = factory
        .open(
            &setup.connector,
            &def,
            Vec::new(),
            StaticSource::shared(None),
            OpenScope::Connector,
        )
        .await
        .err()
        .unwrap();
    let ConnectorError::Local { code, message } = err else {
        panic!("{err:?}");
    };
    assert_eq!(code, "stdio_requires_sandbox");
    #[cfg(not(target_os = "macos"))]
    assert_eq!(message, "local connectors need macOS");
    assert!(!message.is_empty());
}

const ALL_STEPS: [RevocationStep; 4] = [
    RevocationStep::Blocked,
    RevocationStep::Stopped,
    RevocationStep::UpstreamRevoked,
    RevocationStep::SecretsDeleted,
];

async fn connector(setup: &Setup) -> store::Connector {
    store::connector(&setup.db.conn, &setup.connector)
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn revoking_closes_the_connector_and_deletes_its_key() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = setup(&fake).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    assert_eq!(setup.secrets.names().len(), 1);

    setup.connectors.revoke(&setup.connector).await.unwrap();
    let revoked = connector(&setup).await;
    assert_eq!(revoked.status, ConnectorStatus::Revoked);
    assert_eq!(revoked.revocation, ALL_STEPS);
    assert_eq!(revoked.last_error, None);
    assert!(setup.secrets.names().is_empty());
    assert!(setup.connectors.runtime(&setup.connector).is_blocked());

    let sent = fake.received().len();
    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "connector_unavailable");
    assert_eq!(fake.received().len(), sent, "nothing sent after revoking");
    // Again is fine.
    setup.connectors.revoke(&setup.connector).await.unwrap();
    let err = setup.connectors.revoke("missing").await.unwrap_err();
    assert_eq!(err.code(), "connector_not_found");
}

/// The connector is unusable from the first step; a locked keychain only
/// delays the cleanup, which the next start finishes.
#[tokio::test]
async fn a_locked_keychain_leaves_the_revocation_waiting_until_it_opens() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = setup(&fake).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    setup
        .secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);

    let err = setup.connectors.revoke(&setup.connector).await.unwrap_err();
    assert_eq!(err.code(), "credential_store_unavailable");
    let waiting = connector(&setup).await;
    assert_eq!(waiting.status, ConnectorStatus::Revoking);
    assert_eq!(waiting.revocation, ALL_STEPS[..3]);
    assert!(waiting.last_error.unwrap().contains("keychain"));
    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "connector_unavailable");

    // Still locked: still waiting.
    setup.connectors.resume_revocations().await.unwrap();
    assert_eq!(connector(&setup).await.status, ConnectorStatus::Revoking);

    setup
        .secrets
        .broken
        .store(false, std::sync::atomic::Ordering::SeqCst);
    setup.connectors.resume_revocations().await.unwrap();
    let revoked = connector(&setup).await;
    assert_eq!(revoked.status, ConnectorStatus::Revoked);
    assert_eq!(revoked.revocation, ALL_STEPS);
    assert!(setup.secrets.names().is_empty());
}

/// Each change of the connector's status or error is told to whoever listens.
fn told(changes: &mut tokio::sync::broadcast::Receiver<String>) -> usize {
    std::iter::from_fn(|| changes.try_recv().ok()).count()
}

#[tokio::test]
async fn revoking_tells_listeners_as_it_starts_waits_and_ends() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = setup(&fake).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    let mut changes = setup.connectors.subscribe_changes();
    setup
        .secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);

    // Revoking, then waiting for the keychain.
    setup.connectors.revoke(&setup.connector).await.unwrap_err();
    assert_eq!(told(&mut changes), 2);

    // Still waiting, then revoked.
    setup
        .secrets
        .broken
        .store(false, std::sync::atomic::Ordering::SeqCst);
    setup.connectors.revoke(&setup.connector).await.unwrap();
    assert_eq!(told(&mut changes), 1);
    assert_eq!(connector(&setup).await.status, ConnectorStatus::Revoked);
}

/// A Host that exited after the first step: the next start resumes from
/// the second, with a fresh runtime.
#[tokio::test]
async fn an_interrupted_revocation_resumes_after_its_last_step() {
    let setup = setup_at("http://127.0.0.1:9/mcp", Some("k3y")).await;
    store::set_status(
        &setup.db.conn,
        &setup.connector,
        ConnectorStatus::Revoking,
        None,
    )
    .await
    .unwrap();
    record_revocation(
        &setup.db.conn,
        &setup.connector,
        &[RevocationStep::Blocked],
        None,
    )
    .await
    .unwrap();

    setup.connectors.resume_revocations().await.unwrap();
    let revoked = connector(&setup).await;
    assert_eq!(revoked.status, ConnectorStatus::Revoked);
    assert_eq!(revoked.revocation, ALL_STEPS);
    assert!(setup.secrets.names().is_empty());
}

fn user_server(url: &str, auth: UserAuth) -> UserConnector {
    UserConnector {
        name: "Fake".into(),
        url: url.into(),
        auth,
        network: NetworkClass::Local,
    }
}

pub(super) fn service(db: &AppDatabase, secrets: &Arc<MemorySecrets>) -> Connectors {
    Connectors::new(
        db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        secrets.clone(),
    )
}

#[tokio::test]
async fn creating_a_connector_stores_its_key_and_validates_it() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let db = fresh_in_memory_db().await;
    let secrets = Arc::new(MemorySecrets::default());
    let connectors = service(&db, &secrets);
    let created = connectors
        .create(
            user_server(&server.url(), UserAuth::Bearer),
            "Work",
            Some(" k3y "),
        )
        .await
        .unwrap();
    assert_eq!(created.validation.unwrap().added, ["echo"]);
    let connector = store::connector(&db.conn, &created.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(connector.status, ConnectorStatus::Active);
    assert_eq!(connector.label, "Work");
    assert_eq!(
        secrets.names(),
        [format!("connector:{}:api_key", created.id)]
    );
    assert!(fake
        .received()
        .iter()
        .all(|r| r.header("authorization") == Some("Bearer k3y")));
}

#[tokio::test]
async fn a_connector_that_fails_validation_is_kept_as_failed() {
    let db = fresh_in_memory_db().await;
    let secrets = Arc::new(MemorySecrets::default());
    let connectors = service(&db, &secrets);
    let created = connectors
        .create(
            user_server("http://127.0.0.1:9/mcp", UserAuth::None),
            "Work",
            None,
        )
        .await
        .unwrap();
    assert_eq!(created.validation.unwrap_err().code(), "connection_failed");
    let connector = store::connector(&db.conn, &created.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(connector.status, ConnectorStatus::Error);
}

#[tokio::test]
async fn a_refused_creation_leaves_nothing_behind() {
    let url = "http://127.0.0.1:9/mcp";
    let cases = [
        (UserAuth::Bearer, "Work", None, "credential_missing"),
        (UserAuth::Bearer, "Work", Some("  "), "credential_missing"),
        (UserAuth::None, "Work", Some("k3y"), "invalid_credential"),
        (
            UserAuth::Bearer,
            "Work",
            Some("bad\nkey"),
            "invalid_credential",
        ),
        (UserAuth::Bearer, " ", Some("k3y"), "invalid_label"),
    ];
    for (auth, label, secret, code) in cases {
        let db = fresh_in_memory_db().await;
        let secrets = Arc::new(MemorySecrets::default());
        let err = service(&db, &secrets)
            .create(user_server(url, auth), label, secret)
            .await
            .err()
            .unwrap();
        assert_eq!(err.code(), code, "{label:?} {secret:?}");
        assert!(store::connectors(&db.conn).await.unwrap().is_empty());
        assert!(secrets.names().is_empty());
        assert!(crate::db::entities::connector_definition::Entity::find()
            .all(&db.conn)
            .await
            .unwrap()
            .is_empty());
    }

    let mut public = user_server(url, UserAuth::None);
    public.network = NetworkClass::Public;
    let db = fresh_in_memory_db().await;
    let secrets = Arc::new(MemorySecrets::default());
    let err = service(&db, &secrets)
        .create(public, "Work", None)
        .await
        .err()
        .unwrap();
    assert_eq!(err.code(), "invalid_endpoint");

    // A credential store that won't open stores nothing anywhere else.
    secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let err = service(&db, &secrets)
        .create(user_server(url, UserAuth::Bearer), "Work", Some("k3y"))
        .await
        .err()
        .unwrap();
    assert_eq!(err.code(), "credential_store_unavailable");
    assert!(store::connectors(&db.conn).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_new_key_fixes_the_same_connector() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let setup = setup_at(&server.url(), Some("old")).await;
    let id = &setup.connector;
    setup.connectors.validate(id).await.unwrap();

    let blank = setup
        .connectors
        .set_secret(id, " ", None)
        .await
        .unwrap_err();
    assert_eq!(blank.code(), "credential_missing");
    setup
        .connectors
        .set_secret(id, " new ", None)
        .await
        .unwrap();
    setup.connectors.validate(id).await.unwrap();
    assert_eq!(status(&setup).await, (ConnectorStatus::Active, None));
    assert_eq!(setup.secrets.names(), [format!("connector:{id}:api_key")]);
    let last = fake.received().pop().unwrap();
    assert_eq!(last.header("authorization"), Some("Bearer new"));

    setup.connectors.revoke(id).await.unwrap();
    let revoked = setup
        .connectors
        .set_secret(id, "again", None)
        .await
        .unwrap_err();
    assert_eq!(revoked.code(), "connector_unavailable");
    assert!(setup.secrets.names().is_empty(), "a revoked key stays gone");
    let unknown = setup
        .connectors
        .set_secret("nope", "k", None)
        .await
        .unwrap_err();
    assert_eq!(unknown.code(), "connector_not_found");
}
