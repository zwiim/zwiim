//! Live connectors (design r3 §4.1, §4.2). [`Connectors`] holds one
//! [`ConnectorRuntime`] per connector in use and opens upstreams through
//! an [`UpstreamFactory`], the only place that matches on a definition's
//! runtime kind. Nothing here is persisted: MCP sessions don't survive the
//! Host.
//!
//! A connector's upstreams are kept in one of two ways. Most share one for
//! the connector; a local server with `state_scope: session` gets its own
//! child per Zwiim session, started on the session's first call, closed when
//! the session ends or after sitting idle.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::time::Instant;

use async_trait::async_trait;
use sea_orm::DatabaseConnection;
use url::Url;

use super::catalog::CatalogEntry;
use super::credentials::{self, CredentialError, CredentialSource, SecretStore, StaticSource};
use super::definition::{
    self, Auth, ConnectorDefinition, DefinitionError, Runtime, StateScope, UserConnector,
};
use super::egress::{EgressGuard, EgressHttpClient, EndpointRule, Resolver};
use super::executions::Execution;
use super::local::{seatbelt, LocalHost, RuntimeEvent};
use super::mcp::McpUpstream;
use super::oauth::{self, OauthError, OauthSource, TokenCell};
use super::registry::Entry as RegistryEntry;
use super::store::{self, ConnectorStatus, RevocationStep, SnapshotChanges, StoreError};
use super::ui::ShownApp;
use super::upstream::{ConnectorError, ShutdownReason, Upstream};

/// How long connecting to a service, or one listing, may take.
pub(crate) const SERVICE_TIMEOUT: Duration = Duration::from_secs(30);

/// How long a sign-in server may take to answer a revocation.
const REVOKE_TIMEOUT: Duration = Duration::from_secs(10);

/// Whose upstream is being opened.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OpenScope {
    /// The one the connector shares. A remote server has no other.
    Connector,
    /// A local server's child for this Zwiim session.
    Session(String),
}

/// Opens upstreams. The only place that matches on [`Runtime`].
#[async_trait]
pub trait UpstreamFactory: Send + Sync {
    async fn open(
        &self,
        connector_id: &str,
        definition: &ConnectorDefinition,
        endpoints: Vec<EndpointRule>,
        source: Arc<dyn CredentialSource>,
        scope: OpenScope,
    ) -> Result<Arc<dyn Upstream>, ConnectorError>;

    /// The egress client for `endpoints`, which a refresh of an OAuth sign-in
    /// sends its requests through.
    fn egress(&self, endpoints: Vec<EndpointRule>)
        -> Result<Arc<EgressHttpClient>, ConnectorError>;

    /// The guard for `endpoints`, which a sign-in's discovery starts from.
    fn guard(&self, endpoints: Vec<EndpointRule>) -> Arc<EgressGuard>;

    /// Local connectors, where this Host can run them.
    fn local(&self) -> Option<Arc<LocalHost>> {
        None
    }

    /// Deletes what a local connector keeps on disk. A remote one keeps none.
    async fn wipe(&self, _connector_id: &str) -> std::io::Result<()> {
        Ok(())
    }

    /// Deletes what one session's child of a local connector kept.
    async fn wipe_session(&self, _connector_id: &str, _session_id: &str) -> std::io::Result<()> {
        Ok(())
    }
}

/// Remote MCP over Streamable HTTP, through the connector's egress rules,
/// and local (stdio) servers, in Zwiim's sandbox where there is one.
pub struct McpFactory {
    resolver: Arc<dyn Resolver>,
    local: Option<Arc<LocalHost>>,
}

impl McpFactory {
    pub fn new(resolver: Arc<dyn Resolver>, local: Option<Arc<LocalHost>>) -> Self {
        Self { resolver, local }
    }
}

#[async_trait]
impl UpstreamFactory for McpFactory {
    async fn open(
        &self,
        connector_id: &str,
        definition: &ConnectorDefinition,
        endpoints: Vec<EndpointRule>,
        source: Arc<dyn CredentialSource>,
        scope: OpenScope,
    ) -> Result<Arc<dyn Upstream>, ConnectorError> {
        match &definition.runtime {
            Runtime::McpHttp { url, .. } => {
                let url = Url::parse(url).map_err(|e| ConnectorError::Protocol(e.to_string()))?;
                let egress = self.egress(endpoints)?;
                let upstream = McpUpstream::connect_http(&url, egress, source).await?;
                Ok(Arc::new(upstream))
            }
            Runtime::McpStdio(_) => match &self.local {
                Some(local) => {
                    local
                        .open(connector_id, definition, endpoints, &scope)
                        .await
                }
                None => Err(ConnectorError::Local {
                    code: "stdio_requires_sandbox",
                    message: seatbelt::supported()
                        .err()
                        .map_or("local connectors aren't available on this Host", |why| {
                            why.0
                        })
                        .to_string(),
                }),
            },
        }
    }

    fn egress(
        &self,
        endpoints: Vec<EndpointRule>,
    ) -> Result<Arc<EgressHttpClient>, ConnectorError> {
        EgressHttpClient::new(self.guard(endpoints))
            .map(Arc::new)
            .map_err(|e| ConnectorError::Transport(e.to_string()))
    }

    fn guard(&self, endpoints: Vec<EndpointRule>) -> Arc<EgressGuard> {
        Arc::new(EgressGuard::new(endpoints, self.resolver.clone()))
    }

    fn local(&self) -> Option<Arc<LocalHost>> {
        self.local.clone()
    }

    async fn wipe(&self, connector_id: &str) -> std::io::Result<()> {
        match &self.local {
            Some(local) => local.wipe(connector_id).await,
            None => Ok(()),
        }
    }

    async fn wipe_session(&self, connector_id: &str, session_id: &str) -> std::io::Result<()> {
        match &self.local {
            Some(local) => local.wipe_session(connector_id, session_id).await,
            None => Ok(()),
        }
    }
}

/// How a connector's upstreams are kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Pool {
    /// One for the connector.
    Shared,
    /// One for each Zwiim session.
    PerSession,
}

/// How long a session's child may sit unused before it is closed.
pub(crate) const SESSION_IDLE: Duration = Duration::from_secs(10 * 60);

/// How often unused session children are looked for.
const IDLE_SWEEP: Duration = Duration::from_secs(60);

/// The session `validate` opens its one-off child for.
const VALIDATION_SESSION: &str = "validate";

/// A session's child of one connector.
#[derive(Default)]
pub(crate) struct SessionSlot {
    pub(crate) upstream: tokio::sync::Mutex<Option<Arc<dyn Upstream>>>,
    used: Mutex<Option<Instant>>,
}

impl SessionSlot {
    pub(crate) fn touch(&self) {
        *self.used.lock().unwrap() = Some(Instant::now());
    }

    fn idle_since(&self) -> Option<Instant> {
        *self.used.lock().unwrap()
    }
}

/// Everything live for one connector.
pub struct ConnectorRuntime {
    shared: tokio::sync::Mutex<Option<Arc<dyn Upstream>>>,
    /// A local server's children by session, for `state_scope: session`.
    sessions: Mutex<HashMap<String, Arc<SessionSlot>>>,
    /// How the connector's upstreams are kept, for the definition it was
    /// confirmed with.
    pool: Mutex<Option<(String, Pool)>>,
    /// Holds calls back while the service keeps failing.
    breaker: breaker::Breaker,
    /// One permit per call in flight ([`gateway::CALL_SLOTS`]).
    slots: Arc<tokio::sync::Semaphore>,
    /// Set by revocation and Host exit: nothing new starts from here on.
    blocked: AtomicBool,
    /// Wakes whatever waits for `blocked`, an install that mustn't go on.
    blocking: tokio::sync::Notify,
    /// Bumped whenever what agents see may have changed: a connector's
    /// tools, whether it is usable, or a grant. Every connector shares it,
    /// so one change makes every proxy list again. Proxies wait on it.
    revision: Arc<tokio::sync::watch::Sender<u64>>,
    /// The OAuth tokens in use, shared by every upstream this connector
    /// opens, so a refresh is done once.
    oauth: Arc<TokenCell>,
}

impl ConnectorRuntime {
    fn new(revision: Arc<tokio::sync::watch::Sender<u64>>) -> Self {
        Self {
            shared: Default::default(),
            sessions: Default::default(),
            pool: Default::default(),
            oauth: Default::default(),
            breaker: Default::default(),
            slots: Arc::new(tokio::sync::Semaphore::new(gateway::CALL_SLOTS)),
            blocked: Default::default(),
            blocking: Default::default(),
            revision,
        }
    }

    /// Tells waiting proxies to list the connector's tools again.
    fn changed(&self) {
        self.revision.send_modify(|r| *r += 1);
    }

    pub fn revision(&self) -> u64 {
        *self.revision.borrow()
    }

    /// The current revision once it differs from `seen`.
    pub async fn changed_since(&self, seen: u64) -> u64 {
        let mut rx = self.revision.subscribe();
        // The sender lives as long as `self`, so this never fails.
        let _ = rx.wait_for(|r| *r != seen).await;
        let r = *rx.borrow();
        r
    }

    /// Replaces the shared upstream, closing the one it had. Once blocked,
    /// a new upstream is closed instead of kept.
    async fn replace(&self, upstream: Option<Arc<dyn Upstream>>, reason: ShutdownReason) {
        let mut shared = self.shared.lock().await;
        let (keep, close) = if self.is_blocked() {
            (None, [shared.take(), upstream])
        } else {
            let old = shared.take();
            (upstream, [old, None])
        };
        *shared = keep;
        for upstream in close.into_iter().flatten() {
            let _ = upstream.shutdown(reason).await;
        }
    }

    /// Closes the shared upstream if it is still `failed`, so the next use
    /// opens a fresh one. Another call may already have replaced it.
    async fn forget(&self, failed: &Arc<dyn Upstream>) {
        let mut shared = self.shared.lock().await;
        if !shared.as_ref().is_some_and(|s| Arc::ptr_eq(s, failed)) {
            return;
        }
        shared.take();
        drop(shared);
        let _ = failed.shutdown(ShutdownReason::Idle).await;
    }

    /// `session`'s child slot, made on first use.
    pub(crate) fn session_slot(&self, session: &str) -> Arc<SessionSlot> {
        self.sessions
            .lock()
            .unwrap()
            .entry(session.to_string())
            .or_default()
            .clone()
    }

    /// Closes `session`'s child if it is still `failed`, so the next call
    /// starts a fresh one. Returns whether it was.
    async fn forget_session(&self, session: &str, failed: &Arc<dyn Upstream>) -> bool {
        let slot = self.session_slot(session);
        let mut held = slot.upstream.lock().await;
        if !held.as_ref().is_some_and(|s| Arc::ptr_eq(s, failed)) {
            return false;
        }
        held.take();
        drop(held);
        let _ = failed.shutdown(ShutdownReason::Idle).await;
        true
    }

    /// Takes `session`'s child out of the pool and closes it.
    async fn close_session(&self, session: &str, reason: ShutdownReason) -> bool {
        let slot = self.sessions.lock().unwrap().remove(session);
        let Some(slot) = slot else { return false };
        let upstream = slot.upstream.lock().await.take();
        match upstream {
            Some(upstream) => {
                let _ = upstream.shutdown(reason).await;
                true
            }
            None => false,
        }
    }

    /// The sessions whose child has gone unused since before `before`.
    fn idle_sessions(&self, before: Instant) -> Vec<String> {
        self.sessions
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, slot)| slot.idle_since().is_some_and(|used| used < before))
            .map(|(session, _)| session.clone())
            .collect()
    }

    fn remember_pool(&self, definition_hash: &str, pool: Pool) {
        *self.pool.lock().unwrap() = Some((definition_hash.to_string(), pool));
    }

    fn known_pool(&self, definition_hash: &str) -> Option<Pool> {
        match &*self.pool.lock().unwrap() {
            Some((hash, pool)) if hash == definition_hash => Some(*pool),
            _ => None,
        }
    }

    fn block(&self) {
        self.blocked.store(true, Ordering::SeqCst);
        self.blocking.notify_waiters();
    }

    pub fn is_blocked(&self) -> bool {
        self.blocked.load(Ordering::SeqCst)
    }

    /// Returns once the connector is blocked.
    async fn until_blocked(&self) {
        loop {
            let woken = self.blocking.notified();
            if self.is_blocked() {
                return;
            }
            woken.await;
        }
    }

    /// Refuses everything new, then closes what is open: the shared upstream
    /// and every session's. Idempotent.
    pub async fn shutdown_all(&self, reason: ShutdownReason) {
        self.block();
        self.replace(None, reason).await;
        let sessions: Vec<String> = self.sessions.lock().unwrap().keys().cloned().collect();
        for session in sessions {
            self.close_session(&session, reason).await;
        }
    }
}

/// Why validating a connector failed. `code()` is the stable name clients
/// see.
#[derive(Debug, thiserror::Error)]
pub enum ValidateError {
    #[error("no connector {0}")]
    NotFound(String),
    #[error("the connector is {0}")]
    Unavailable(ConnectorStatus),
    #[error("the connector's definition changed; confirm it again")]
    DefinitionChanged,
    #[error(transparent)]
    Credential(CredentialError),
    /// The service couldn't be reached or listed; recorded on the
    /// connector as `error`.
    #[error("{0}")]
    Failed(String),
    /// The service refused the key; recorded on the connector as
    /// `needs_reauth`, so the user is asked for a new one.
    #[error("the service refused the key")]
    KeyRefused,
    /// A connector sent no key and its service asks for a sign-in; recorded
    /// on the connector as `needs_reauth`.
    #[error("the service needs a sign-in")]
    SignInRequired,
    /// A local connector that can't start, for a reason the person can act
    /// on (`runtime_missing`, `folders_needed`, `install_failed`, ...);
    /// recorded on the connector as `error`.
    #[error("{message}")]
    Local { code: &'static str, message: String },
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl ValidateError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "connector_not_found",
            Self::Unavailable(_) => "connector_unavailable",
            Self::DefinitionChanged => "definition_changed",
            Self::Credential(e) => e.code(),
            Self::Failed(_) | Self::KeyRefused | Self::SignInRequired => "connection_failed",
            Self::Local { code, .. } => code,
            Self::Store(_) => "internal",
        }
    }
}

/// Why a connector couldn't be created. Nothing of it is left behind.
#[derive(Debug, thiserror::Error)]
pub enum CreateError {
    #[error(transparent)]
    Definition(#[from] DefinitionError),
    #[error(transparent)]
    Credential(CredentialError),
    /// A folder the person chose can't be given to a server.
    #[error(transparent)]
    Folder(#[from] definition::FolderError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl CreateError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Definition(e) | Self::Store(StoreError::Definition(e)) => e.code(),
            Self::Credential(e) => e.code(),
            Self::Folder(_) => "folder_refused",
            Self::Store(StoreError::InvalidLabel) => "invalid_label",
            Self::Store(_) => "internal",
        }
    }
}

/// What the person chose when adding a local connector, beside what its
/// definition says.
#[derive(Clone, Debug, Default)]
pub struct LocalChoices {
    /// The folders for the definition's slots. A slot with no entry, or no
    /// path, is left for the person to approve later.
    pub folders: Vec<FolderChoice>,
    /// The keys, by the name of the environment variable each is given as.
    pub secrets: HashMap<String, String>,
}

#[derive(Clone, Debug)]
pub struct FolderChoice {
    pub name: String,
    pub path: Option<std::path::PathBuf>,
    pub write: bool,
}

/// A new connector and how its first validation went. A validation that
/// failed leaves the connector in place, recorded as `error`.
pub struct Created {
    pub id: String,
    pub validation: Result<SnapshotChanges, ValidateError>,
}

/// Why a revocation hasn't finished. The connector is unusable whatever
/// this says; only the cleanup is outstanding.
#[derive(Debug, thiserror::Error)]
pub enum RevokeError {
    #[error("no connector {0}")]
    NotFound(String),
    /// Retried on the next start, or the next revoke.
    #[error("{WAITING_FOR_STORE}: {0}")]
    WaitingForStore(String),
    /// A local connector's files couldn't be deleted; retried like the above.
    #[error("{WAITING_FOR_FILES}: {0}")]
    WaitingForFiles(String),
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl RevokeError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "connector_not_found",
            Self::WaitingForStore(_) => "credential_store_unavailable",
            Self::WaitingForFiles(_) => "files_not_deleted",
            Self::Store(_) => "internal",
        }
    }
}

/// A credential store that wouldn't open while a request needed it.
fn locked() -> CredentialError {
    CredentialError::StoreUnavailable("the keychain is locked".into())
}

/// Shown on a connector added with a sign-in, until it is signed in.
const SIGN_IN_TO_FINISH: &str = "Sign in to finish adding";

/// Shown on a connector that sends no key, when its service asks for a sign-in.
const SIGN_IN_WANTED: &str = "The service needs a sign-in";

/// Shown on a connector that sends no key, when its service refuses it.
const NO_KEY_REFUSED: &str = "The service refused the request, and this connector sends no key";

/// Shown on a connector whose secrets couldn't be deleted yet.
const WAITING_FOR_STORE: &str = "Waiting for the keychain to remove credentials";

/// Shown on a local connector whose files couldn't be deleted yet.
const WAITING_FOR_FILES: &str = "Waiting to delete the connector's files";

/// The Host's live connectors.
pub struct Connectors {
    db: DatabaseConnection,
    factory: Arc<dyn UpstreamFactory>,
    secrets: Arc<dyn SecretStore>,
    runtimes: Mutex<HashMap<String, Arc<ConnectorRuntime>>>,
    /// Each call's record as it starts and as it ends.
    executions: tokio::sync::broadcast::Sender<Execution>,
    /// Calls waiting on the user, and what sessions allowed.
    asking: Arc<ask::Asking>,
    /// What agents see, shared by every [`ConnectorRuntime`].
    revision: Arc<tokio::sync::watch::Sender<u64>>,
    /// The id of each connector whose status or error just changed.
    changes: tokio::sync::broadcast::Sender<String>,
    /// A Node or uv download's progress and end.
    runtime_events: tokio::sync::broadcast::Sender<RuntimeEvent>,
    /// The sign-ins waiting for a browser, one per connector.
    sign_ins: Mutex<HashMap<String, sign_in::Running>>,
    next_sign_in: AtomicU64,
    /// Each MCP App a call showed, once kept.
    apps: tokio::sync::broadcast::Sender<ShownApp>,
    /// The reads of app pages still running after their calls returned.
    app_reads: tokio_util::task::TaskTracker,
}

/// The Host's connectors, made on first use and shared with whatever
/// must see them once they are (agent launches, the delegation listener).
pub type SharedConnectors = Arc<tokio::sync::OnceCell<Arc<Connectors>>>;

/// Records a slow listener may fall behind by; it re-lists after that.
const EXECUTION_EVENTS: usize = 256;

impl Connectors {
    pub fn new(
        db: DatabaseConnection,
        factory: Arc<dyn UpstreamFactory>,
        secrets: Arc<dyn SecretStore>,
    ) -> Self {
        let changes = tokio::sync::broadcast::channel(EXECUTION_EVENTS).0;
        // Local connectors tell listeners of an install or a blocked host.
        let runtime_events = tokio::sync::broadcast::channel(EXECUTION_EVENTS).0;
        if let Some(local) = factory.local() {
            local.attach(changes.clone(), runtime_events.clone());
        }
        Self {
            db,
            factory,
            secrets,
            runtimes: Mutex::default(),
            executions: tokio::sync::broadcast::channel(EXECUTION_EVENTS).0,
            asking: Arc::default(),
            revision: Arc::new(tokio::sync::watch::channel(0).0),
            changes,
            runtime_events,
            sign_ins: Mutex::default(),
            next_sign_in: AtomicU64::new(1),
            apps: tokio::sync::broadcast::channel(EXECUTION_EVENTS).0,
            app_reads: tokio_util::task::TaskTracker::new(),
        }
    }

    /// Local connectors, where this Host can run them: their runtimes and
    /// install state.
    pub fn local(&self) -> Option<Arc<LocalHost>> {
        self.factory.local()
    }

    /// Connector `id`'s MCP App was refused `origin`: one the person could
    /// allow joins the connector's blocked hosts, and listeners are told.
    pub async fn app_blocked(&self, id: &str, origin: &str) -> Result<(), StoreError> {
        if !store::can_allow(&self.db, id, origin).await? {
            return Ok(());
        }
        store::record_blocked_times(&self.db, id, origin, 1).await?;
        let _ = self.changes.send(id.to_string());
        Ok(())
    }

    /// The id of each connector as its status or error changes. A listener
    /// that falls behind lists the connectors again.
    pub fn subscribe_changes(&self) -> tokio::sync::broadcast::Receiver<String> {
        self.changes.subscribe()
    }

    /// A Node or uv download's progress, and how it ended.
    pub fn subscribe_runtime(&self) -> tokio::sync::broadcast::Receiver<RuntimeEvent> {
        self.runtime_events.subscribe()
    }

    /// What agents may see changed outside a connector's own runtime (a
    /// grant): proxies list their tools again.
    pub fn exposure_changed(&self) {
        self.revision.send_modify(|r| *r += 1);
    }

    /// Each call's record as it starts and as it ends.
    pub fn subscribe_executions(&self) -> tokio::sync::broadcast::Receiver<Execution> {
        self.executions.subscribe()
    }

    /// Each MCP App a call showed, once it is kept for its chat.
    pub fn subscribe_apps(&self) -> tokio::sync::broadcast::Receiver<ShownApp> {
        self.apps.subscribe()
    }

    /// Waits for every app page read started so far to end.
    #[cfg(test)]
    pub(crate) async fn apps_settled(&self) {
        self.app_reads.close();
        self.app_reads.wait().await;
        self.app_reads.reopen();
    }

    /// Connector `id`'s runtime, made on first use.
    pub fn runtime(&self, id: &str) -> Arc<ConnectorRuntime> {
        self.runtimes
            .lock()
            .unwrap()
            .entry(id.to_string())
            .or_insert_with(|| Arc::new(ConnectorRuntime::new(self.revision.clone())))
            .clone()
    }

    /// Connects to connector `id`'s service afresh, lists its tools and
    /// records them. Success makes the connector `active`; a service that
    /// can't be reached, refuses the credential or can't be listed makes it
    /// `error`. A credential store that won't open changes nothing: the
    /// keychain may only be locked.
    pub async fn validate(&self, id: &str) -> Result<SnapshotChanges, ValidateError> {
        let connector = store::connector(&self.db, id)
            .await?
            .ok_or_else(|| ValidateError::NotFound(id.into()))?;
        let runtime = self.runtime(id);
        if matches!(
            connector.status,
            ConnectorStatus::Revoking | ConnectorStatus::Revoked
        ) || runtime.is_blocked()
        {
            return Err(ValidateError::Unavailable(connector.status));
        }
        let Opened { upstream, pool } = match self.open(&connector, None).await {
            Ok(opened) => opened,
            Err(ValidateError::KeyRefused) => {
                self.refused(&connector).await?;
                return Err(ValidateError::KeyRefused);
            }
            Err(ValidateError::SignInRequired) => {
                self.wants_sign_in(&connector).await?;
                return Err(ValidateError::SignInRequired);
            }
            Err(ValidateError::Credential(CredentialError::NeedsReauth)) => {
                self.refused(&connector).await?;
                return Err(ValidateError::Credential(CredentialError::NeedsReauth));
            }
            Err(e) => {
                // A credential store that won't open may only be locked.
                let recorded = match &e {
                    ValidateError::Credential(CredentialError::StoreUnavailable(_)) => None,
                    ValidateError::Credential(c) => Some(c.to_string()),
                    ValidateError::Failed(message) | ValidateError::Local { message, .. } => {
                        Some(message.clone())
                    }
                    _ => None,
                };
                if let Some(message) = recorded {
                    self.set_status(&connector, ConnectorStatus::Error, Some(&message))
                        .await?;
                }
                return Err(e);
            }
        };
        let listing = match timeout(upstream.list_tools()).await {
            Ok(listing) => listing,
            Err(ConnectorError::KeyRefused) => {
                let _ = upstream.shutdown(ShutdownReason::Idle).await;
                self.refused(&connector).await?;
                return Err(ValidateError::KeyRefused);
            }
            Err(ConnectorError::SignInRequired) => {
                let _ = upstream.shutdown(ShutdownReason::Idle).await;
                self.wants_sign_in(&connector).await?;
                return Err(ValidateError::SignInRequired);
            }
            Err(ConnectorError::NeedsReauth) => {
                let _ = upstream.shutdown(ShutdownReason::Idle).await;
                self.refused(&connector).await?;
                return Err(ValidateError::Credential(CredentialError::NeedsReauth));
            }
            Err(ConnectorError::CredentialStore) => {
                let _ = upstream.shutdown(ShutdownReason::Idle).await;
                return Err(ValidateError::Credential(locked()));
            }
            Err(e) => {
                let _ = upstream.shutdown(ShutdownReason::Idle).await;
                let message = self.redact(&connector, &e.to_string()).await?;
                self.set_status(&connector, ConnectorStatus::Error, Some(&message))
                    .await?;
                return Err(ValidateError::Failed(message));
            }
        };
        let changes = store::save_tool_snapshot(&self.db, id, &listing.tools).await?;
        self.set_status(&connector, ConnectorStatus::Active, None)
            .await?;
        // It answered: calls held back may go again.
        runtime.breaker.reset();
        if pool == Pool::PerSession {
            // Its tools are listed; each session gets a child of its own.
            let _ = upstream.shutdown(ShutdownReason::Idle).await;
            self.wipe_session_files(id, VALIDATION_SESSION).await;
        } else {
            runtime
                .replace(Some(upstream.clone()), ShutdownReason::Idle)
                .await;
            self.follow(id, &upstream);
        }
        if !changes.is_empty() {
            runtime.changed();
        }
        Ok(changes)
    }

    /// Keeps connector `id`'s snapshot in step with what `upstream`'s
    /// service reports (`list_changed`), while it is the shared upstream:
    /// each report lists the tools again, and a changed list moves the
    /// revision. A listing that fails keeps the snapshot as it was.
    fn follow(&self, id: &str, upstream: &Arc<dyn Upstream>) {
        let db = self.db.clone();
        let id = id.to_string();
        let runtime = self.runtime(&id);
        let mut reports = upstream.tool_changes();
        let upstream = Arc::downgrade(upstream);
        tokio::spawn(async move {
            while reports.changed().await.is_ok() {
                let Some(current) = upstream.upgrade() else {
                    return;
                };
                let shared = runtime.shared.lock().await.clone();
                if runtime.is_blocked() || !shared.is_some_and(|s| Arc::ptr_eq(&s, &current)) {
                    return;
                }
                let listing = match timeout(current.list_tools()).await {
                    Ok(listing) => listing,
                    Err(e) => {
                        tracing::warn!("[connectors] couldn't list {id}'s changed tools: {e}");
                        continue;
                    }
                };
                drop(current);
                match store::save_tool_snapshot(&db, &id, &listing.tools).await {
                    Ok(changes) if !changes.is_empty() => runtime.changed(),
                    Ok(_) => {}
                    Err(e) => tracing::warn!("[connectors] couldn't record {id}'s tools: {e}"),
                }
            }
        });
    }

    /// Opens a new upstream for `connector` as the user confirmed it: its
    /// definition unchanged, its credential, its endpoints. Changes nothing.
    /// `session` is the Zwiim session a local server's child is for; without
    /// one, a local server with a child per session gets one for validating.
    async fn open(
        &self,
        connector: &store::Connector,
        session: Option<&str>,
    ) -> Result<Opened, ValidateError> {
        let definition = store::definition(&self.db, &connector.definition_id)
            .await?
            .ok_or_else(|| ValidateError::Failed("the connector's definition is gone".into()))?;
        if definition.hash() != connector.definition_hash {
            return Err(ValidateError::DefinitionChanged);
        }
        let runtime = self.runtime(&connector.id);
        let pool = pool_of(&definition);
        runtime.remember_pool(&connector.definition_hash, pool);
        let scope = match pool {
            Pool::Shared => OpenScope::Connector,
            Pool::PerSession => {
                OpenScope::Session(session.unwrap_or(VALIDATION_SESSION).to_string())
            }
        };
        let endpoints = store::service_rules(&self.db, &connector.id).await?;
        let source = self
            .credential_source(connector, &definition, &endpoints)
            .await?;
        let opening = self
            .factory
            .open(&connector.id, &definition, endpoints, source, scope);
        let opened = if matches!(definition.runtime, Runtime::McpStdio(_)) {
            // An install takes as long as it takes, but not past a revoke.
            tokio::select! {
                opened = opening => opened,
                () = runtime.until_blocked() => Err(ConnectorError::Local {
                    code: "connector_unavailable",
                    message: "the connector was revoked".into(),
                }),
            }
        } else {
            timeout(opening).await
        };
        opened
            .map(|upstream| Opened { upstream, pool })
            .map_err(|e| match e {
                ConnectorError::KeyRefused => ValidateError::KeyRefused,
                ConnectorError::SignInRequired => ValidateError::SignInRequired,
                ConnectorError::NeedsReauth => {
                    ValidateError::Credential(CredentialError::NeedsReauth)
                }
                ConnectorError::CredentialStore => ValidateError::Credential(locked()),
                ConnectorError::Local { code, message } => ValidateError::Local { code, message },
                e => ValidateError::Failed(credentials::redact(
                    &*self.secrets,
                    &connector.id,
                    &definition.auth,
                    &e.to_string(),
                )),
            })
    }

    /// Where `connector`'s requests get their credential: its key, or its
    /// OAuth sign-in, which has to exist and be with the issuer it was made
    /// with, and is refreshed as the client it was made as.
    async fn credential_source(
        &self,
        connector: &store::Connector,
        definition: &ConnectorDefinition,
        endpoints: &[EndpointRule],
    ) -> Result<Arc<dyn CredentialSource>, ValidateError> {
        if !matches!(definition.auth, Auth::Oauth { .. }) {
            let credential =
                credentials::credential(&*self.secrets, &connector.id, &definition.auth)
                    .map_err(ValidateError::Credential)?;
            return Ok(StaticSource::shared(credential));
        }
        let needs_sign_in = || ValidateError::Credential(CredentialError::NeedsReauth);
        let issuer = connector
            .oauth_issuer
            .as_deref()
            .ok_or_else(needs_sign_in)?;
        let stored = oauth::load_tokens(&*self.secrets, &connector.id, issuer)
            .map_err(ValidateError::Credential)?;
        let client = oauth::signed_in_client(&self.db, &*self.secrets, &stored)
            .await
            .map_err(|e| match e {
                OauthError::ClientNeeded => needs_sign_in(),
                OauthError::StoreUnavailable(cause) => {
                    ValidateError::Credential(CredentialError::StoreUnavailable(cause))
                }
                other => ValidateError::Failed(other.to_string()),
            })?;
        let egress = self
            .factory
            .egress(endpoints.to_vec())
            .map_err(|e| ValidateError::Failed(e.to_string()))?;
        let source = OauthSource::open(
            self.runtime(&connector.id).oauth.clone(),
            self.secrets.clone(),
            &connector.id,
            issuer,
            egress,
            client,
        )
        .await
        .map_err(ValidateError::Credential)?;
        Ok(source)
    }

    /// Marks `connector` as needing a new key, or a new sign-in: its service
    /// refused this one. A connector that sends no key has none to replace,
    /// so a service that refuses it is just one it can't connect to.
    async fn refused(&self, connector: &store::Connector) -> Result<(), StoreError> {
        let auth = store::definition_auth(&self.db, &connector.definition_id).await?;
        let (status, message) = match auth {
            Some(Auth::Oauth { .. }) => (
                ConnectorStatus::NeedsReauth,
                CredentialError::NeedsReauth.to_string(),
            ),
            Some(Auth::None) => (ConnectorStatus::Error, NO_KEY_REFUSED.to_string()),
            _ => (
                ConnectorStatus::NeedsReauth,
                ValidateError::KeyRefused.to_string(),
            ),
        };
        self.set_status(connector, status, Some(&message)).await
    }

    /// Marks `connector`, which sends no key, as waiting for a sign-in: its
    /// service asked for one. Signing in switches it to OAuth.
    async fn wants_sign_in(&self, connector: &store::Connector) -> Result<(), StoreError> {
        self.set_status(
            connector,
            ConnectorStatus::NeedsReauth,
            Some(SIGN_IN_WANTED),
        )
        .await
    }

    /// `text` without `connector`'s secrets.
    async fn redact(&self, connector: &store::Connector, text: &str) -> Result<String, StoreError> {
        let auth = store::definition_auth(&self.db, &connector.definition_id)
            .await?
            .ok_or_else(|| StoreError::DefinitionNotFound(connector.definition_id.clone()))?;
        Ok(credentials::redact(
            &*self.secrets,
            &connector.id,
            &auth,
            text,
        ))
    }

    /// Moves `connector` to `status`, telling proxies when that changes
    /// whether it is usable.
    async fn set_status(
        &self,
        connector: &store::Connector,
        status: ConnectorStatus,
        last_error: Option<&str>,
    ) -> Result<(), StoreError> {
        store::set_status(&self.db, &connector.id, status, last_error).await?;
        let _ = self.changes.send(connector.id.clone());
        if (connector.status == ConnectorStatus::Active) != (status == ConnectorStatus::Active) {
            self.runtime(&connector.id).changed();
        }
        Ok(())
    }
}

impl Connectors {
    /// How `connector`'s upstreams are kept.
    pub(crate) async fn pool(&self, connector: &store::Connector) -> Result<Pool, StoreError> {
        let runtime = self.runtime(&connector.id);
        if let Some(pool) = runtime.known_pool(&connector.definition_hash) {
            return Ok(pool);
        }
        let definition = store::definition(&self.db, &connector.definition_id)
            .await?
            .ok_or_else(|| StoreError::DefinitionNotFound(connector.definition_id.clone()))?;
        let pool = pool_of(&definition);
        runtime.remember_pool(&connector.definition_hash, pool);
        Ok(pool)
    }

    /// The Host is exiting: every open server of every connector is closed
    /// now, a local one killed with its whole process group, rather than left
    /// to be dropped with the process. The connectors refuse new calls
    /// afterwards.
    pub async fn shutdown(&self) {
        let runtimes: Vec<Arc<ConnectorRuntime>> =
            self.runtimes.lock().unwrap().values().cloned().collect();
        futures::future::join_all(
            runtimes
                .iter()
                .map(|runtime| runtime.shutdown_all(ShutdownReason::HostShutdown)),
        )
        .await;
    }

    /// Zwiim session `session_id` ended: what it allowed for itself goes with
    /// it, and so do its local servers, killed and their folders deleted.
    pub async fn end_session(&self, session_id: &str) {
        self.forget_session_allows(session_id);
        let runtimes: Vec<(String, Arc<ConnectorRuntime>)> = self
            .runtimes
            .lock()
            .unwrap()
            .iter()
            .map(|(id, runtime)| (id.clone(), runtime.clone()))
            .collect();
        for (id, runtime) in runtimes {
            if runtime
                .close_session(session_id, ShutdownReason::SessionEnded)
                .await
            {
                self.wipe_session_files(&id, session_id).await;
            }
        }
    }

    /// Closes the local servers no session has used for [`SESSION_IDLE`], as
    /// of `now`.
    pub async fn close_idle_sessions(&self, now: Instant) {
        let runtimes: Vec<(String, Arc<ConnectorRuntime>)> = self
            .runtimes
            .lock()
            .unwrap()
            .iter()
            .map(|(id, runtime)| (id.clone(), runtime.clone()))
            .collect();
        let Some(before) = now.checked_sub(SESSION_IDLE) else {
            return;
        };
        for (id, runtime) in runtimes {
            for session in runtime.idle_sessions(before) {
                if runtime.close_session(&session, ShutdownReason::Idle).await {
                    self.wipe_session_files(&id, &session).await;
                }
            }
        }
    }

    /// Closes idle local servers every minute.
    pub fn spawn_idle_sweeper(self: &Arc<Self>) {
        let connectors = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(IDLE_SWEEP);
            loop {
                tick.tick().await;
                let Some(connectors) = connectors.upgrade() else {
                    return;
                };
                connectors.close_idle_sessions(Instant::now()).await;
            }
        });
    }

    /// Deletes what a session's child of connector `id` left. Where the
    /// files are of no more use, a failure is only logged.
    async fn wipe_session_files(&self, id: &str, session_id: &str) {
        if let Err(e) = self.factory.wipe_session(id, session_id).await {
            tracing::warn!("[connectors] couldn't delete {id}'s files of a session: {e}");
        }
    }

    /// Tells listeners connector `id` changed in a way its status doesn't
    /// show (its folders).
    pub fn announce(&self, id: &str) {
        let _ = self.changes.send(id.to_string());
    }

    /// Lets local connector `id` reach `origin`, from the child's next
    /// connection on. It is no longer listed as blocked.
    pub async fn allow_endpoint(&self, id: &str, origin: &str) -> Result<(), StoreError> {
        store::allow_endpoint(&self.db, id, origin).await?;
        self.endpoints_changed(id).await
    }

    /// Takes back an origin [`Self::allow_endpoint`] allowed.
    pub async fn remove_allowed_endpoint(&self, id: &str, origin: &str) -> Result<(), StoreError> {
        store::remove_allowed(&self.db, id, origin).await?;
        self.endpoints_changed(id).await
    }

    /// Connector `id`'s endpoint rules changed: its running children use the
    /// new ones, and listeners are told.
    async fn endpoints_changed(&self, id: &str) -> Result<(), StoreError> {
        let rules = store::endpoint_rules(&self.db, id).await?;
        match self.factory.local() {
            Some(local) => local.set_rules(id, rules),
            None => {
                let _ = self.changes.send(id.to_string());
            }
        }
        Ok(())
    }
}

impl Connectors {
    /// Connects a server the user added by URL: its definition, a connector
    /// labelled `label` confirming it, and `secret` stored for its one
    /// credential field. Then validated at once. Everything is checked before
    /// anything is written, and a failure while writing undoes the rest.
    pub async fn create(
        &self,
        server: UserConnector,
        label: &str,
        secret: Option<&str>,
    ) -> Result<Created, CreateError> {
        let definition = definition::from_user(server, chrono::Utc::now())?;
        self.create_from(definition, label, secret, LocalChoices::default())
            .await
    }

    /// Connects a service from the catalog, built by the Host from its own
    /// list. Otherwise like [`Self::create`].
    pub async fn create_from_catalog(
        &self,
        entry: &CatalogEntry,
        label: &str,
        secret: Option<&str>,
        local: LocalChoices,
    ) -> Result<Created, CreateError> {
        let definition = entry.definition(chrono::Utc::now())?;
        self.create_from(definition, label, secret, local).await
    }

    /// Connects a server from the MCP Registry, built by the Host from what
    /// the Registry says. Otherwise like [`Self::create`].
    pub async fn create_from_registry(
        &self,
        entry: &RegistryEntry,
        label: &str,
        secret: Option<&str>,
    ) -> Result<Created, CreateError> {
        let definition = entry
            .definition(chrono::Utc::now())
            .map_err(|reason| CreateError::Definition(DefinitionError::Invalid(reason)))?;
        self.create_from(definition, label, secret, LocalChoices::default())
            .await
    }

    /// Connects a server found in an agent's settings. Like [`Self::create`],
    /// but the definition records where it came from (`source_ref`).
    pub async fn create_imported(
        &self,
        server: UserConnector,
        source_ref: &str,
        label: &str,
        secret: Option<&str>,
    ) -> Result<Created, CreateError> {
        let mut definition = definition::from_user(server, chrono::Utc::now())?;
        definition.source.reference = Some(source_ref.to_string());
        self.create_from(definition, label, secret, LocalChoices::default())
            .await
    }

    /// Connects a local server from npm or PyPI, its package already pinned
    /// by the Host: the user's form, an import, or a Registry entry.
    pub async fn create_local(
        &self,
        server: definition::LocalConnector,
        label: &str,
        local: LocalChoices,
    ) -> Result<Created, CreateError> {
        let definition = definition::from_local(server, chrono::Utc::now())?;
        self.create_from(definition, label, None, local).await
    }

    async fn create_from(
        &self,
        definition: ConnectorDefinition,
        label: &str,
        secret: Option<&str>,
        local: LocalChoices,
    ) -> Result<Created, CreateError> {
        let stdio = matches!(definition.runtime, Runtime::McpStdio(_));
        if stdio && self.local().is_none() {
            return Err(DefinitionError::StdioRequiresSandbox.into());
        }
        if !stdio && (!local.folders.is_empty() || !local.secrets.is_empty()) {
            return Err(DefinitionError::Invalid(
                "folders and environment keys are for local connectors".into(),
            )
            .into());
        }
        let values = if stdio {
            local.secrets
        } else {
            secret_values(&definition.auth, secret)
        };
        credentials::check_secrets(&definition.auth, &values).map_err(CreateError::Credential)?;
        let folders = approved_folders(&definition, &local.folders)?;
        store::save_definition(&self.db, &definition).await?;
        let connector =
            match store::create_connector(&self.db, &definition.id, label, self.secrets.kind())
                .await
            {
                Ok(connector) => connector,
                Err(e) => {
                    self.discard(&definition.id, None, &definition.auth).await;
                    return Err(e.into());
                }
            };
        if let Err(e) =
            credentials::save_secrets(&*self.secrets, &connector.id, &definition.auth, &values)
        {
            self.discard(&definition.id, Some(&connector.id), &definition.auth)
                .await;
            return Err(CreateError::Credential(e));
        }
        if !folders.is_empty() {
            if let Err(e) = store::set_folders(&self.db, &connector.id, &folders).await {
                self.discard(&definition.id, Some(&connector.id), &definition.auth)
                    .await;
                return Err(e.into());
            }
        }
        if matches!(definition.auth, Auth::Oauth { .. }) {
            // Nothing to connect with until the person signs in.
            self.set_status(
                &connector,
                ConnectorStatus::NeedsReauth,
                Some(SIGN_IN_TO_FINISH),
            )
            .await?;
            return Ok(Created {
                id: connector.id,
                validation: Ok(SnapshotChanges::default()),
            });
        }
        let validation = self.validate(&connector.id).await;
        Ok(Created {
            id: connector.id,
            validation,
        })
    }

    /// Replaces connector `id`'s key with `secret`, for a key that was
    /// wrong, expired or rotated. Validate it afterwards: the connector is
    /// the same one, its tools and label kept. Refused once it is revoking.
    /// `field` names which key of a connector with several (a local server's
    /// environment variables) is replaced; the others stay. Without it, a
    /// connector's one key.
    pub async fn set_secret(
        &self,
        id: &str,
        secret: &str,
        field: Option<&str>,
    ) -> Result<(), ValidateError> {
        let connector = store::connector(&self.db, id)
            .await?
            .ok_or_else(|| ValidateError::NotFound(id.into()))?;
        if matches!(
            connector.status,
            ConnectorStatus::Revoking | ConnectorStatus::Revoked
        ) || self.runtime(id).is_blocked()
        {
            return Err(ValidateError::Unavailable(connector.status));
        }
        let auth = store::definition_auth(&self.db, &connector.definition_id)
            .await?
            .ok_or_else(|| StoreError::DefinitionNotFound(connector.definition_id.clone()))?;
        if let Some(field) = field {
            return credentials::save_secret(&*self.secrets, id, &auth, field, secret)
                .map_err(ValidateError::Credential);
        }
        let values = secret_values(&auth, Some(secret));
        credentials::save_secrets(&*self.secrets, id, &auth, &values)
            .map_err(ValidateError::Credential)
    }

    /// Undoes a creation that failed part way.
    async fn discard(&self, definition_id: &str, connector_id: Option<&str>, auth: &Auth) {
        if let Some(id) = connector_id {
            let _ = credentials::delete_secrets(&*self.secrets, id, auth);
        }
        if let Err(e) = store::discard_definition(&self.db, definition_id).await {
            tracing::warn!("[connectors] couldn't discard definition {definition_id}: {e}");
        }
    }
}

/// The folders the person chose, each checked as one a server may be given
/// and named by a slot of the definition. A slot with no path isn't approved
/// yet and is left out.
fn approved_folders(
    definition: &ConnectorDefinition,
    choices: &[FolderChoice],
) -> Result<Vec<(String, std::path::PathBuf, bool)>, CreateError> {
    let mut approved = Vec::new();
    for choice in choices {
        if !definition
            .security
            .filesystem
            .iter()
            .any(|slot| slot.name == choice.name)
        {
            return Err(DefinitionError::Invalid(format!(
                "the server has no folder named {:?}",
                choice.name
            ))
            .into());
        }
        if approved.iter().any(|(name, _, _)| name == &choice.name) {
            return Err(
                DefinitionError::Invalid(format!("{:?} is chosen twice", choice.name)).into(),
            );
        }
        if let Some(path) = &choice.path {
            approved.push((
                choice.name.clone(),
                definition::approve_folder(path)?,
                choice.write,
            ));
        }
    }
    Ok(approved)
}

/// `secret` as the value of `auth`'s one credential field.
fn secret_values(auth: &Auth, secret: Option<&str>) -> HashMap<String, String> {
    let Some(secret) = secret else {
        return HashMap::new();
    };
    let name = match auth {
        Auth::Static { fields } => fields.first().map(|f| f.name.clone()),
        Auth::None | Auth::Oauth { .. } => None,
    };
    // A secret for a server that takes none is refused by name.
    HashMap::from([(name.unwrap_or_else(|| "secret".into()), secret.into())])
}

impl Connectors {
    /// Revokes connector `id` (design r3 §4.4): refused at once, then its
    /// upstreams closed and its secrets deleted, each step recorded so an
    /// interrupted revocation resumes where it stopped. Running it again is
    /// fine. A credential store that won't open leaves the connector
    /// `revoking`, waiting for it.
    pub async fn revoke(&self, id: &str) -> Result<(), RevokeError> {
        let connector = store::connector(&self.db, id)
            .await?
            .ok_or_else(|| RevokeError::NotFound(id.into()))?;
        if connector.status == ConnectorStatus::Revoked {
            return Ok(());
        }
        let runtime = self.runtime(id);
        // In memory first, so nothing in flight can start using it again.
        runtime.block();
        runtime.changed();
        self.sign_in_cancel(id).await;
        self.end_approvals_for(id).await;
        let mut done = connector.revocation.clone();
        if !done.contains(&RevocationStep::Blocked) {
            if connector.status != ConnectorStatus::Revoking {
                self.set_status(&connector, ConnectorStatus::Revoking, None)
                    .await?;
            }
            self.finished(id, &mut done, RevocationStep::Blocked)
                .await?;
        }
        if !done.contains(&RevocationStep::Stopped) {
            runtime.shutdown_all(ShutdownReason::Revoked).await;
            self.finished(id, &mut done, RevocationStep::Stopped)
                .await?;
        }
        if !done.contains(&RevocationStep::UpstreamRevoked) {
            // Static keys have nothing to revoke at the service.
            if let Err(e) = self.revoke_at_service(&connector).await {
                self.waiting(id, &done, WAITING_FOR_STORE).await?;
                return Err(e);
            }
            self.finished(id, &mut done, RevocationStep::UpstreamRevoked)
                .await?;
        }
        if !done.contains(&RevocationStep::SecretsDeleted) {
            let auth = store::definition_auth(&self.db, &connector.definition_id)
                .await?
                .ok_or_else(|| StoreError::DefinitionNotFound(connector.definition_id.clone()))?;
            if let Err(e) = credentials::delete_secrets(&*self.secrets, id, &auth) {
                self.waiting(id, &done, WAITING_FOR_STORE).await?;
                return Err(RevokeError::WaitingForStore(e.to_string()));
            }
            self.finished(id, &mut done, RevocationStep::SecretsDeleted)
                .await?;
        }
        // Only a local connector has files, so only its record has the step.
        if !done.contains(&RevocationStep::FilesWiped) && self.is_local(&connector).await? {
            if let Err(e) = self.factory.wipe(id).await {
                self.waiting(id, &done, WAITING_FOR_FILES).await?;
                return Err(RevokeError::WaitingForFiles(e.to_string()));
            }
            self.finished(id, &mut done, RevocationStep::FilesWiped)
                .await?;
        }
        self.set_status(&connector, ConnectorStatus::Revoked, None)
            .await?;
        Ok(())
    }

    async fn is_local(&self, connector: &store::Connector) -> Result<bool, StoreError> {
        let definition = store::definition(&self.db, &connector.definition_id)
            .await?
            .ok_or_else(|| StoreError::DefinitionNotFound(connector.definition_id.clone()))?;
        Ok(matches!(definition.runtime, Runtime::McpStdio(_)))
    }

    /// Records that revocation of `id` waits for `message`, and says so.
    async fn waiting(
        &self,
        id: &str,
        done: &[RevocationStep],
        message: &str,
    ) -> Result<(), StoreError> {
        store::record_revocation(&self.db, id, done, Some(message)).await?;
        let _ = self.changes.send(id.to_string());
        Ok(())
    }

    /// Asks the sign-in server to revoke `connector`'s tokens (RFC 7009), if
    /// it signed in and the server has a place for it. The user asked for the
    /// connector to be gone, so a server that can't be reached or says no is
    /// only logged. A credential store that won't open is the one thing that
    /// waits: the tokens can't be read to revoke, or deleted after.
    async fn revoke_at_service(&self, connector: &store::Connector) -> Result<(), RevokeError> {
        let Some(issuer) = connector.oauth_issuer.as_deref() else {
            return Ok(());
        };
        let stored = match oauth::load_tokens(&*self.secrets, &connector.id, issuer) {
            Ok(stored) => stored,
            Err(CredentialError::StoreUnavailable(cause)) => {
                return Err(RevokeError::WaitingForStore(cause))
            }
            // Nothing kept, or kept for another sign-in server: nothing to revoke.
            Err(_) => return Ok(()),
        };
        let Some(endpoint) = stored.revocation_endpoint.as_deref() else {
            return Ok(());
        };
        let asked = async {
            let client = oauth::signed_in_client(&self.db, &*self.secrets, &stored)
                .await
                .map_err(|e| e.to_string())?;
            let endpoints = store::service_rules(&self.db, &connector.id)
                .await
                .map_err(|e| e.to_string())?;
            let egress = self.factory.egress(endpoints).map_err(|e| e.to_string())?;
            tokio::time::timeout(
                REVOKE_TIMEOUT,
                oauth::revoke(&egress, &client, endpoint, &stored.tokens),
            )
            .await
            .map_err(|_| "it didn't answer in time".to_string())?
        }
        .await;
        if let Err(why) = asked {
            tracing::warn!(
                "[connectors] couldn't revoke {}'s tokens at its sign-in server: {why}",
                connector.id
            );
        }
        Ok(())
    }

    async fn finished(
        &self,
        id: &str,
        done: &mut Vec<RevocationStep>,
        step: RevocationStep,
    ) -> Result<(), StoreError> {
        done.push(step);
        store::record_revocation(&self.db, id, done, None).await
    }

    /// Finishes every revocation a Host exit interrupted. Run at start; one
    /// that still waits for the credential store stays `revoking`.
    pub async fn resume_revocations(&self) -> Result<(), StoreError> {
        for connector in store::connectors(&self.db).await? {
            if connector.status != ConnectorStatus::Revoking {
                continue;
            }
            if let Err(e) = self.revoke(&connector.id).await {
                tracing::warn!("[connectors] revocation of {} waits: {e}", connector.id);
            }
        }
        Ok(())
    }
}

/// An upstream just opened, and how its connector keeps them.
struct Opened {
    upstream: Arc<dyn Upstream>,
    pool: Pool,
}

/// A local server with `state_scope: session` gets a child per session;
/// everything else shares one.
fn pool_of(definition: &ConnectorDefinition) -> Pool {
    match &definition.runtime {
        Runtime::McpStdio(stdio) if stdio.state_scope == StateScope::Session => Pool::PerSession,
        _ => Pool::Shared,
    }
}

async fn timeout<T>(
    work: impl std::future::Future<Output = Result<T, ConnectorError>>,
) -> Result<T, ConnectorError> {
    tokio::time::timeout(SERVICE_TIMEOUT, work)
        .await
        .map_err(|_| ConnectorError::Transport("the service didn't answer in time".into()))?
}

mod ask;
mod breaker;
mod gateway;
mod offer;
mod sign_in;

pub use ask::{AnswerError, ApprovalAnswer, ApprovalCard, ApprovalCards, CallSession, NoCards};
pub use offer::Offered;
pub use sign_in::{SignIn, SignInError};

#[cfg(test)]
mod tests;
