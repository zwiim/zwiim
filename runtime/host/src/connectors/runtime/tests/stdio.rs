//! How a local server's children are kept, opened and closed, with a fake
//! factory that records what happens. The real launcher is tested in
//! `connectors::local::children`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use serde_json::{json, Map, Value};
use tokio::time::Instant;

use crate::connectors::credentials::{save_secrets, CredentialSource, MemorySecrets, SecretStore};
use crate::connectors::definition::ConnectorDefinition;
use crate::connectors::egress::{EgressGuard, EgressHttpClient, EndpointRule, SystemResolver};
use crate::connectors::grants::{self, Fallback, Scope};
use crate::connectors::local::children::tests::stdio_definition;
use crate::connectors::runtime::{
    CallSession, Connectors, McpFactory, NoCards, OpenScope, RevokeError, UpstreamFactory,
    SESSION_IDLE,
};
use crate::connectors::store::{
    self, create_connector, record_revocation, save_definition, ConnectorStatus, CredentialStore,
    RevocationStep,
};
use crate::connectors::upstream::{
    CallFailure, CallOutput, ConnectorError, DispatchMark, ShutdownReason, ToolDefinition,
    ToolListing, UnknownCause, Upstream, UpstreamCall,
};
use crate::db::test_helpers::fresh_in_memory_db;
use crate::db::AppDatabase;

/// What happened, in order: `open:<n>:<scope>`, `shutdown:<n>`,
/// `wipe_session:<id>`, `wipe`, `secret_deleted`.
#[derive(Default)]
struct Log(Mutex<Vec<String>>);

impl Log {
    fn push(&self, line: impl Into<String>) {
        self.0.lock().unwrap().push(line.into());
    }

    fn take(&self) -> Vec<String> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }

    fn all(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }
}

/// Secrets that say when they are deleted.
struct RecordedSecrets {
    inner: MemorySecrets,
    log: Arc<Log>,
}

impl SecretStore for RecordedSecrets {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        self.inner.get(name)
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.inner.set(name, value)
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        self.log.push("secret_deleted");
        self.inner.delete(name)
    }

    fn kind(&self) -> CredentialStore {
        self.inner.kind()
    }
}

#[derive(Default)]
struct Fake {
    log: Arc<Log>,
    next: AtomicUsize,
    /// What the next opens fail with.
    refuse: Mutex<Option<ConnectorError>>,
    /// Children opened from now on hold their calls until closed.
    hang: AtomicBool,
    /// The next call on the next child that takes one finds it gone.
    gone_once: AtomicBool,
    /// What a child lists; changed to change the tools.
    description: Mutex<String>,
    /// The next `wipe` fails, as a folder that is busy would.
    wipe_fails: AtomicBool,
}

struct FakeChild {
    n: usize,
    log: Arc<Log>,
    description: String,
    hang: bool,
    gone: AtomicBool,
    closed: AtomicBool,
    closing: tokio::sync::Notify,
    tool_changes: tokio::sync::watch::Sender<u64>,
}

#[async_trait]
impl Upstream for FakeChild {
    async fn list_tools(&self) -> Result<ToolListing, ConnectorError> {
        Ok(ToolListing {
            tools: vec![ToolDefinition {
                name: "echo".into(),
                title: None,
                description: Some(self.description.clone()),
                input_schema: json!({ "type": "object" }),
                output_schema: None,
                annotations: None,
                ui: None,
            }],
            ttl: None,
        })
    }

    async fn call(
        &self,
        call: UpstreamCall,
        dispatch: &DispatchMark,
    ) -> Result<CallOutput, CallFailure> {
        if self.gone.swap(false, Ordering::SeqCst) {
            return Err(CallFailure::NotSent(ConnectorError::Closed));
        }
        dispatch.mark();
        if self.hang {
            loop {
                let closing = self.closing.notified();
                if self.closed.load(Ordering::SeqCst) {
                    return Err(CallFailure::OutcomeUnknown(UnknownCause::ConnectionLost));
                }
                closing.await;
            }
        }
        let text = call.arguments["text"].as_str().unwrap_or("");
        Ok(CallOutput {
            content: vec![json!({ "type": "text", "text": format!("child {}: {text}", self.n) })],
            structured_content: None,
            is_error: false,
        })
    }

    async fn probe(&self) -> Result<(), ConnectorError> {
        Ok(())
    }

    fn tool_changes(&self) -> tokio::sync::watch::Receiver<u64> {
        self.tool_changes.subscribe()
    }

    async fn shutdown(&self, _reason: ShutdownReason) -> Result<(), ConnectorError> {
        if !self.closed.swap(true, Ordering::SeqCst) {
            self.log.push(format!("shutdown:{}", self.n));
        }
        self.closing.notify_waiters();
        Ok(())
    }
}

#[async_trait]
impl UpstreamFactory for Fake {
    async fn open(
        &self,
        _connector_id: &str,
        _definition: &ConnectorDefinition,
        _endpoints: Vec<EndpointRule>,
        _source: Arc<dyn CredentialSource>,
        scope: OpenScope,
    ) -> Result<Arc<dyn Upstream>, ConnectorError> {
        if let Some(e) = self.refuse.lock().unwrap().clone() {
            return Err(e);
        }
        let n = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        self.log.push(format!("open:{n}:{scope:?}"));
        let description = self.description.lock().unwrap().clone();
        Ok(Arc::new(FakeChild {
            n,
            log: self.log.clone(),
            description,
            hang: self.hang.load(Ordering::SeqCst),
            gone: AtomicBool::new(self.gone_once.swap(false, Ordering::SeqCst)),
            closed: AtomicBool::new(false),
            closing: tokio::sync::Notify::new(),
            tool_changes: tokio::sync::watch::channel(0).0,
        }))
    }

    fn egress(
        &self,
        endpoints: Vec<EndpointRule>,
    ) -> Result<Arc<EgressHttpClient>, ConnectorError> {
        McpFactory::new(Arc::new(SystemResolver), None).egress(endpoints)
    }

    fn guard(&self, endpoints: Vec<EndpointRule>) -> Arc<EgressGuard> {
        McpFactory::new(Arc::new(SystemResolver), None).guard(endpoints)
    }

    async fn wipe(&self, _connector_id: &str) -> std::io::Result<()> {
        if self.wipe_fails.swap(false, Ordering::SeqCst) {
            return Err(std::io::Error::other("a file is busy"));
        }
        self.log.push("wipe");
        Ok(())
    }

    async fn wipe_session(&self, _connector_id: &str, session_id: &str) -> std::io::Result<()> {
        self.log.push(format!("wipe_session:{session_id}"));
        Ok(())
    }
}

struct Pool {
    db: AppDatabase,
    secrets: Arc<RecordedSecrets>,
    fake: Arc<Fake>,
    connectors: Arc<Connectors>,
    id: String,
}

impl Pool {
    /// A stored local connector over the fake, not yet validated. It holds
    /// one key, saved.
    async fn stored(edit: impl FnOnce(&mut Value)) -> Self {
        let db = fresh_in_memory_db().await;
        let fake = Arc::new(Fake::default());
        *fake.description.lock().unwrap() = "Echoes".into();
        let secrets = Arc::new(RecordedSecrets {
            inner: MemorySecrets::default(),
            log: fake.log.clone(),
        });
        let definition = stdio_definition("pool_c1", |def| {
            def["auth"] = json!({ "kind": "static", "fields": [
                { "name": "token", "placement": "env", "env": "POOL_TOKEN" },
            ] });
            edit(def);
        });
        save_definition(&db.conn, &definition).await.unwrap();
        let id = create_connector(&db.conn, &definition.id, "Work", CredentialStore::Keychain)
            .await
            .unwrap()
            .id;
        let values = HashMap::from([("token".to_string(), "tok-1".to_string())]);
        save_secrets(&*secrets, &id, &definition.auth, &values).unwrap();
        let connectors = Arc::new(Connectors::new(
            db.conn.clone(),
            fake.clone(),
            secrets.clone(),
        ));
        Self {
            db,
            secrets,
            fake,
            connectors,
            id,
        }
    }

    /// Validated, every tool allowed for every session, the log empty.
    async fn active(edit: impl FnOnce(&mut Value)) -> Self {
        let pool = Self::stored(edit).await;
        pool.connectors.validate(&pool.id).await.unwrap();
        pool.allow().await;
        pool.fake.log.take();
        // Counting children from the first one a session starts.
        pool.fake.next.store(0, Ordering::SeqCst);
        pool
    }

    async fn allow(&self) {
        let grant = grants::set_grant(
            &self.db.conn,
            &self.id,
            Scope::default(),
            Fallback::Ask,
            Fallback::Ask,
        )
        .await
        .unwrap();
        grants::allow_all(&self.db.conn, grant.id).await.unwrap();
    }

    async fn said(&self, session: &str, text: &str) -> (bool, String) {
        let session = CallSession {
            session_id: session.into(),
            conversation_id: None,
            workspace_id: None,
            agent: "codex".into(),
            engine: false,
            cards: Arc::new(NoCards),
        };
        let mut arguments = Map::new();
        arguments.insert("text".into(), json!(text));
        let output = self
            .connectors
            .call(&session, &self.id, "echo", arguments)
            .await;
        (
            output.is_error,
            output.content[0]["text"].as_str().unwrap().to_string(),
        )
    }

    async fn connector(&self) -> store::Connector {
        store::connector(&self.db.conn, &self.id)
            .await
            .unwrap()
            .unwrap()
    }
}

#[tokio::test]
async fn validating_a_session_scoped_connector_leaves_no_child_behind() {
    let pool = Pool::stored(|_| {}).await;
    let changes = pool.connectors.validate(&pool.id).await.unwrap();
    assert_eq!(changes.added, ["echo"]);
    assert_eq!(pool.connector().await.status, ConnectorStatus::Active);
    assert_eq!(
        pool.fake.log.all(),
        [
            "open:1:Session(\"validate\")",
            "shutdown:1",
            "wipe_session:validate"
        ]
    );
}

#[tokio::test]
async fn session_children_are_separate() {
    let pool = Pool::active(|_| {}).await;

    assert_eq!(pool.said("s1", "a").await, (false, "child 1: a".into()));
    assert_eq!(pool.said("s2", "b").await, (false, "child 2: b".into()));
    // A session's later calls go to its own child.
    assert_eq!(pool.said("s1", "c").await, (false, "child 1: c".into()));
    assert_eq!(
        pool.fake.log.all(),
        ["open:1:Session(\"s1\")", "open:2:Session(\"s2\")"]
    );
}

#[tokio::test]
async fn connection_scope_shares_one_child() {
    let pool = Pool::active(|def| {
        def["trust"] = json!("catalog_verified");
        def["runtime"]["state_scope"] = json!("connection");
    })
    .await;
    // Validating opened the one child and kept it for every session.
    assert_eq!(pool.said("s1", "a").await, (false, "child 1: a".into()));
    assert_eq!(pool.said("s2", "b").await, (false, "child 1: b".into()));
    assert!(pool.fake.log.take().is_empty());
}

#[tokio::test]
async fn end_session_kills_and_wipes() {
    let pool = Pool::active(|_| {}).await;
    pool.said("s1", "a").await;
    pool.said("s2", "b").await;
    pool.fake.log.take();

    pool.connectors.end_session("s1").await;

    assert_eq!(pool.fake.log.take(), ["shutdown:1", "wipe_session:s1"]);
    // The other session's child is untouched; a later call there still works.
    assert_eq!(pool.said("s2", "c").await, (false, "child 2: c".into()));
    // Ending a session that has no child, or twice, does nothing.
    pool.connectors.end_session("s1").await;
    pool.connectors.end_session("never").await;
    assert!(pool.fake.log.take().is_empty());
}

#[tokio::test]
async fn idle_child_is_reaped_after_10_min() {
    let pool = Pool::active(|_| {}).await;
    pool.said("s1", "a").await;
    pool.fake.log.take();
    let start = Instant::now();

    pool.connectors
        .close_idle_sessions(start + SESSION_IDLE - Duration::from_secs(60))
        .await;
    assert!(pool.fake.log.take().is_empty());

    pool.connectors
        .close_idle_sessions(start + SESSION_IDLE + Duration::from_secs(60))
        .await;
    assert_eq!(pool.fake.log.take(), ["shutdown:1", "wipe_session:s1"]);

    // Its next call starts a new one.
    assert_eq!(pool.said("s1", "b").await, (false, "child 2: b".into()));
}

#[tokio::test]
async fn revoke_kills_before_secrets_deleted() {
    let pool = Pool::active(|_| {}).await;
    pool.said("s1", "a").await;
    pool.said("s2", "b").await;
    pool.fake.log.take();

    pool.connectors.revoke(&pool.id).await.unwrap();

    let log = pool.fake.log.take();
    let at = |line: &str| log.iter().position(|l| l == line).unwrap();
    assert!(at("shutdown:1") < at("secret_deleted"), "{log:?}");
    assert!(at("shutdown:2") < at("secret_deleted"), "{log:?}");
    assert!(at("secret_deleted") < at("wipe"), "{log:?}");
    assert_eq!(log.last().map(String::as_str), Some("wipe"));
    let revoked = pool.connector().await;
    assert_eq!(revoked.status, ConnectorStatus::Revoked);
    assert_eq!(
        revoked.revocation,
        [
            RevocationStep::Blocked,
            RevocationStep::Stopped,
            RevocationStep::UpstreamRevoked,
            RevocationStep::SecretsDeleted,
            RevocationStep::FilesWiped,
        ]
    );
    // Nothing more starts.
    let (is_error, _) = pool.said("s3", "late").await;
    assert!(is_error);
    assert!(pool.fake.log.take().is_empty());
}

#[tokio::test]
async fn revoke_resumes_after_crash_between_secrets_and_wipe() {
    let pool = Pool::active(|_| {}).await;
    pool.said("s1", "a").await;
    pool.fake.wipe_fails.store(true, Ordering::SeqCst);

    // The files are busy: everything before is done and the connector waits.
    let err = pool.connectors.revoke(&pool.id).await.unwrap_err();
    assert!(matches!(err, RevokeError::WaitingForFiles(_)), "{err:?}");
    assert_eq!(err.code(), "files_not_deleted");
    let waiting = pool.connector().await;
    assert_eq!(waiting.status, ConnectorStatus::Revoking);
    assert_eq!(
        waiting.revocation,
        [
            RevocationStep::Blocked,
            RevocationStep::Stopped,
            RevocationStep::UpstreamRevoked,
            RevocationStep::SecretsDeleted,
        ]
    );
    pool.fake.log.take();

    // A Host that starts again finishes it, deleting nothing twice.
    let restarted = Connectors::new(
        pool.db.conn.clone(),
        pool.fake.clone(),
        pool.secrets.clone(),
    );
    restarted.resume_revocations().await.unwrap();

    assert_eq!(pool.fake.log.take(), ["wipe"]);
    let revoked = pool.connector().await;
    assert_eq!(revoked.status, ConnectorStatus::Revoked);
    assert_eq!(revoked.revocation.last(), Some(&RevocationStep::FilesWiped));
}

#[tokio::test]
async fn a_crash_between_secrets_and_wipe_leaves_the_wipe_to_the_next_start() {
    let pool = Pool::active(|_| {}).await;
    // As the database a crashed Host leaves.
    store::set_status(&pool.db.conn, &pool.id, ConnectorStatus::Revoking, None)
        .await
        .unwrap();
    record_revocation(
        &pool.db.conn,
        &pool.id,
        &[
            RevocationStep::Blocked,
            RevocationStep::Stopped,
            RevocationStep::UpstreamRevoked,
            RevocationStep::SecretsDeleted,
        ],
        None,
    )
    .await
    .unwrap();

    let restarted = Connectors::new(
        pool.db.conn.clone(),
        pool.fake.clone(),
        pool.secrets.clone(),
    );
    restarted.resume_revocations().await.unwrap();

    assert_eq!(pool.fake.log.take(), ["wipe"]);
    assert_eq!(pool.connector().await.status, ConnectorStatus::Revoked);
}

#[tokio::test]
async fn revoke_mid_call_ends_call_with_error() {
    let pool = Arc::new(Pool::active(|_| {}).await);
    pool.fake.hang.store(true, Ordering::SeqCst);
    let call = {
        let pool = pool.clone();
        tokio::spawn(async move { pool.said("s1", "slow").await })
    };
    // The call is in the child.
    tokio::time::timeout(Duration::from_secs(5), async {
        while !pool.fake.log.all().iter().any(|l| l.starts_with("open:")) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;

    pool.connectors.revoke(&pool.id).await.unwrap();

    let (is_error, text) = tokio::time::timeout(Duration::from_secs(5), call)
        .await
        .expect("the call ended")
        .unwrap();
    assert!(is_error, "{text}");
    let log = pool.fake.log.all();
    let at = |line: &str| log.iter().position(|l| l == line).unwrap();
    assert!(at("shutdown:1") < at("secret_deleted"), "{log:?}");
}

#[tokio::test]
async fn a_child_that_is_gone_is_replaced_for_the_call() {
    let pool = Pool::active(|_| {}).await;
    pool.fake.gone_once.store(true, Ordering::SeqCst);

    // The first child finds itself gone before the call is sent.
    assert_eq!(pool.said("s1", "a").await, (false, "child 2: a".into()));
    assert_eq!(
        pool.fake.log.all(),
        [
            "open:1:Session(\"s1\")",
            "shutdown:1",
            "wipe_session:s1",
            "open:2:Session(\"s1\")"
        ]
    );
}

#[tokio::test]
async fn a_child_whose_tools_changed_is_not_called_with_the_old_approval() {
    let pool = Pool::active(|_| {}).await;
    *pool.fake.description.lock().unwrap() = "Echoes, and now more".into();

    let (is_error, text) = pool.said("s1", "a").await;

    assert!(is_error);
    assert!(text.contains("tools changed"), "{text}");
    assert_eq!(pool.fake.log.all(), ["open:1:Session(\"s1\")"]);
}

#[tokio::test]
async fn missing_runtime_reports_code() {
    let pool = Pool::stored(|_| {}).await;
    *pool.fake.refuse.lock().unwrap() = Some(ConnectorError::Local {
        code: "runtime_missing",
        message: "Needs Node 22.21 or later (found 20.11.0)".into(),
    });

    let err = pool.connectors.validate(&pool.id).await.unwrap_err();

    assert_eq!(err.code(), "runtime_missing");
    let stored = pool.connector().await;
    assert_eq!(stored.status, ConnectorStatus::Error);
    assert_eq!(
        stored.last_error.as_deref(),
        Some("Needs Node 22.21 or later (found 20.11.0)")
    );
}

#[tokio::test]
async fn unapproved_folder_reports_code() {
    let pool = Pool::active(|_| {}).await;
    *pool.fake.refuse.lock().unwrap() = Some(ConnectorError::Local {
        code: "folders_needed",
        message: "Choose a folder for notes".into(),
    });

    // A call says what to do, and is not counted against the service.
    let (is_error, text) = pool.said("s1", "a").await;

    assert!(is_error);
    assert!(text.contains("Choose a folder for notes"), "{text}");
    assert_eq!(pool.connector().await.status, ConnectorStatus::Active);
}

#[tokio::test]
async fn non_macos_reports_stdio_requires_sandbox() {
    let pool = Pool::stored(|_| {}).await;
    // The factory a Host without a sandbox has.
    let connectors = Connectors::new(
        pool.db.conn.clone(),
        Arc::new(McpFactory::new(Arc::new(SystemResolver), None)),
        pool.secrets.clone(),
    );

    let err = connectors.validate(&pool.id).await.unwrap_err();

    assert_eq!(err.code(), "stdio_requires_sandbox");
    assert_eq!(pool.connector().await.status, ConnectorStatus::Error);
}
