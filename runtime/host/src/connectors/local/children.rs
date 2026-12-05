//! Starting a local connector's server (stdio design §6.6). [`LocalHost`] is
//! what the Host builds once Seatbelt is there: the egress proxy, the runtimes
//! and the place connectors keep their files. Opening a connector checks what
//! it needs in turn, so each missing piece has a name the person can act on:
//!
//! ```text
//! runtime_missing    Node or uv isn't there, or is too old
//! folders_needed     a folder the server asks for isn't approved
//! credential_missing a key the server takes in its environment isn't saved
//! install_failed     the pinned package couldn't be installed
//! ```
//!
//! then starts the server under Seatbelt with a proxy lease of its own.
//! [`StdioUpstream`] owns the child and the lease: closing it kills the
//! child's whole process group first, then drops the lease, and a watchdog
//! kills a group that grows past a memory cap.

use std::collections::{HashMap, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use sea_orm::DatabaseConnection;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{broadcast, watch};
use tokio::task::JoinHandle;

use super::package::{self, ConnectorDir, Entry, PackageError, PackageKind, Resolved};
use super::proxy::{EgressProxy, OnBlocked, ProxyLease, RulesFn};
use super::runtimes::{FoundRuntime, RuntimeError, RuntimeKind, RuntimeState, Runtimes};
use super::seatbelt::{self, child_env, Launch, LaunchError, LaunchSpec, Seatbelt};
use crate::connectors::credentials::{self, CredentialError, SecretStore};
use crate::connectors::definition::{
    approve_folder, ConnectorDefinition, Package, Runtime, StdioRuntime,
};
use crate::connectors::egress::{EndpointRule, Resolver};
use crate::connectors::mcp::McpUpstream;
use crate::connectors::runtime::{OpenScope, SERVICE_TIMEOUT};
use crate::connectors::store;
use crate::connectors::upstream::{
    CallFailure, CallOutput, ConnectorError, DispatchMark, ShutdownReason, ToolListing, Upstream,
    UpstreamCall,
};

/// Memory a child's process group may hold before it is killed. macOS has no
/// limit a process can set on itself, so the group is watched.
const MEMORY_LIMIT: u64 = 1 << 30;
const MEMORY_CHECK_EVERY: Duration = Duration::from_secs(5);
/// Told to the agent and the breaker when the watchdog killed the child.
const TOO_MUCH_MEMORY: &str = "the local server used too much memory and was stopped";
/// How long a server may take to end its session before it is killed anyway.
const CLOSE_WAIT: Duration = Duration::from_secs(3);
/// How much of what a server wrote to stderr goes into an error.
const STDERR_CHARS: usize = 500;

/// A connector's package, as the person sees it being installed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InstallState {
    /// Nothing installed, and nothing happening.
    None,
    Installing,
    Installed,
    /// The last attempt failed, with why. Opening the connector again tries
    /// again, from what the failed attempt kept.
    Failed(String),
}

#[derive(Clone)]
enum Install {
    Running,
    Failed(String),
}

/// What the proxy's callback and installs need from the service above:
/// where to say a connector changed, and what its install is doing.
#[derive(Default)]
struct Shared {
    changes: OnceLock<broadcast::Sender<String>>,
    runtime_events: OnceLock<broadcast::Sender<RuntimeEvent>>,
    installs: Mutex<HashMap<String, Install>>,
}

/// A runtime as the person is told of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuntimeReport {
    pub state: RuntimeState,
    /// Why the last install failed, until the next one starts.
    pub error: Option<String>,
}

/// A runtime's state moved: download progress, or the end of an install.
#[derive(Clone, Debug)]
pub struct RuntimeEvent {
    pub kind: RuntimeKind,
    pub report: RuntimeReport,
}

impl Shared {
    fn changed(&self, id: &str) {
        if let Some(changes) = self.changes.get() {
            let _ = changes.send(id.to_string());
        }
    }

    fn runtime_moved(&self, kind: RuntimeKind, report: RuntimeReport) {
        if let Some(events) = self.runtime_events.get() {
            let _ = events.send(RuntimeEvent { kind, report });
        }
    }

    fn set(&self, id: &str, install: Option<Install>) {
        let mut installs = self.installs.lock().unwrap_or_else(PoisonError::into_inner);
        match install {
            Some(install) => installs.insert(id.to_string(), install),
            None => installs.remove(id),
        };
    }

    fn get(&self, id: &str) -> Option<Install> {
        self.installs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .cloned()
    }
}

/// Clears "installing" when an install ends any way, a dropped future too.
struct Installing<'a> {
    shared: &'a Shared,
    id: &'a str,
    finished: bool,
}

impl Drop for Installing<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.shared.set(self.id, None);
            self.shared.changed(self.id);
        }
    }
}

/// How far a child's memory is watched.
#[derive(Clone, Copy)]
struct Limits {
    memory: u64,
    every: Duration,
}

type RuleCell = Arc<Mutex<Vec<EndpointRule>>>;

/// Everything needed to run local connectors on this Host.
pub struct LocalHost {
    pub proxy: Arc<EgressProxy>,
    pub runtimes: Arc<Runtimes>,
    db: DatabaseConnection,
    secrets: Arc<dyn SecretStore>,
    resolver: Arc<dyn Resolver>,
    launcher: Arc<dyn Launch>,
    /// Where each connector's folder is.
    root: PathBuf,
    shared: Arc<Shared>,
    /// A connector's endpoint rules as the running children see them.
    rules: Mutex<HashMap<String, RuleCell>>,
    /// One install at a time per connector.
    installs: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    limits: Limits,
    /// Why each runtime's last install failed.
    runtime_errors: Mutex<HashMap<RuntimeKind, String>>,
    #[cfg(test)]
    sources: Option<package::Sources>,
    /// Stands in for the registries when a test resolves a package.
    #[cfg(test)]
    pub(crate) registry: Mutex<Option<TestRegistry>>,
}

#[cfg(test)]
pub(crate) type TestRegistry =
    Box<dyn Fn(PackageKind, &str, Option<&str>) -> Result<Resolved, PackageError> + Send + Sync>;

impl LocalHost {
    /// The Host's local connectors, or `None` where the sandbox isn't
    /// available (the reason is logged). Folders of sessions that a Host exit
    /// cut short are removed: no child survives to use them.
    pub async fn start(
        db: DatabaseConnection,
        secrets: Arc<dyn SecretStore>,
        resolver: Arc<dyn Resolver>,
    ) -> Option<Arc<Self>> {
        if let Err(why) = seatbelt::supported() {
            tracing::info!("[connectors] local connectors are off: {why}");
            return None;
        }
        let shared = Arc::new(Shared::default());
        let proxy = match EgressProxy::start(resolver.clone(), record_blocked(&db, notify(&shared)))
            .await
        {
            Ok(proxy) => proxy,
            Err(e) => {
                tracing::warn!("[connectors] the egress proxy didn't start: {e}");
                return None;
            }
        };
        let runtimes = Arc::new(Runtimes::new(
            crate::paths::zwiim_runtimes_root(),
            Some(super::runtimes::search_path(
                std::env::var_os("PATH"),
                dirs::home_dir().as_deref(),
            )),
        ));
        let host = Self::new(
            db,
            secrets,
            resolver,
            proxy,
            runtimes,
            Arc::new(Seatbelt),
            crate::paths::zwiim_connectors_root(),
            shared,
        );
        host.remove_session_folders().await;
        Some(Arc::new(host))
    }

    #[allow(clippy::too_many_arguments)]
    fn new(
        db: DatabaseConnection,
        secrets: Arc<dyn SecretStore>,
        resolver: Arc<dyn Resolver>,
        proxy: Arc<EgressProxy>,
        runtimes: Arc<Runtimes>,
        launcher: Arc<dyn Launch>,
        root: PathBuf,
        shared: Arc<Shared>,
    ) -> Self {
        Self {
            proxy,
            runtimes,
            db,
            secrets,
            resolver,
            launcher,
            root,
            shared,
            rules: Mutex::default(),
            installs: Mutex::default(),
            limits: Limits {
                memory: MEMORY_LIMIT,
                every: MEMORY_CHECK_EVERY,
            },
            runtime_errors: Mutex::default(),
            #[cfg(test)]
            sources: None,
            #[cfg(test)]
            registry: Mutex::default(),
        }
    }

    /// Where the Host is told that a connector changed (its install, or a
    /// host it blocked). Set once, by the service that lists connectors.
    pub(crate) fn attach(
        &self,
        changes: broadcast::Sender<String>,
        runtime_events: broadcast::Sender<RuntimeEvent>,
    ) {
        let _ = self.shared.changes.set(changes);
        let _ = self.shared.runtime_events.set(runtime_events);
    }

    pub fn dir(&self, id: &str) -> ConnectorDir {
        ConnectorDir::under(&self.root, id)
    }

    /// What `package` runs on.
    pub fn runtime_kind(package: &Package) -> RuntimeKind {
        match package {
            Package::Npm { .. } => RuntimeKind::Node,
            Package::Pypi { .. } => RuntimeKind::Uv,
        }
    }

    /// How connector `id`'s install stands: running or failed in this
    /// process, else installed once its lock is saved.
    pub async fn install_state(&self, id: &str) -> InstallState {
        match self.shared.get(id) {
            Some(Install::Running) => InstallState::Installing,
            Some(Install::Failed(why)) => InstallState::Failed(why),
            None => match store::lock(&self.db, id).await {
                Ok(Some(_)) => InstallState::Installed,
                _ => InstallState::None,
            },
        }
    }

    /// Downloads the runtime `kind` for Zwiim to use (the card's button).
    /// `progress` gets bytes done and the total when known.
    pub async fn install_runtime(
        &self,
        kind: RuntimeKind,
        progress: impl Fn(u64, Option<u64>) + Send + Sync,
    ) -> Result<FoundRuntime, RuntimeError> {
        let http = super::runtimes::download_client(self.resolver.clone())?;
        self.runtimes.install(kind, Arc::new(http), progress).await
    }

    /// Looks `name` up in its registry: the pin an install is checked against.
    pub async fn resolve(
        &self,
        kind: PackageKind,
        name: &str,
        version: Option<&str>,
    ) -> Result<Resolved, PackageError> {
        #[cfg(test)]
        if let Some(registry) = &*self.registry.lock().unwrap_or_else(PoisonError::into_inner) {
            return registry(kind, name, version);
        }
        let http = package::registry_client(self.resolver.clone())?;
        package::resolve(&http, kind, name, version).await
    }

    /// How runtime `kind` stands, with why its last install failed.
    pub async fn runtime_report(&self, kind: RuntimeKind) -> RuntimeReport {
        let state = self.runtimes.state(kind).await;
        let error = match state {
            RuntimeState::Missing { .. } => self
                .runtime_errors
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&kind)
                .cloned(),
            _ => None,
        };
        RuntimeReport { state, error }
    }

    /// Starts downloading runtime `kind` in the background, or continues a
    /// paused download, and answers how it stands now. Progress and the end
    /// are told as [`RuntimeEvent`]s. Nothing starts for a runtime that is
    /// ready or already being installed.
    pub async fn start_runtime_install(self: &Arc<Self>, kind: RuntimeKind) -> RuntimeReport {
        let report = self.runtime_report(kind).await;
        let (done, total) = match report.state {
            RuntimeState::Ready(_) | RuntimeState::Installing { .. } => return report,
            RuntimeState::Paused { done, total } => (done, total),
            RuntimeState::Missing { .. } => (0, None),
        };
        self.runtime_errors
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&kind);
        let host = self.clone();
        tokio::spawn(async move {
            let shared = host.shared.clone();
            let result = host
                .install_runtime(kind, |done, total| {
                    shared.runtime_moved(
                        kind,
                        RuntimeReport {
                            state: RuntimeState::Installing { done, total },
                            error: None,
                        },
                    );
                })
                .await;
            match result {
                Ok(_) | Err(RuntimeError::Paused { .. }) => {}
                Err(e) => {
                    tracing::warn!("[connectors] installing {} failed: {e}", kind.name());
                    host.runtime_errors
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .insert(kind, format!("Couldn't download {}: {e}", kind.name()));
                }
            }
            let report = host.runtime_report(kind).await;
            host.shared.runtime_moved(kind, report);
        });
        RuntimeReport {
            state: RuntimeState::Installing { done, total },
            error: None,
        }
    }

    /// Gives the running children of connector `id` these endpoint rules from
    /// their next connection on, closes the tunnels they no longer allow, and
    /// tells listeners.
    pub fn set_rules(&self, id: &str, rules: Vec<EndpointRule>) {
        *self
            .rule_cell(id)
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = rules;
        self.proxy.rules_changed(id);
        self.shared.changed(id);
    }

    fn rule_cell(&self, id: &str) -> RuleCell {
        self.rules
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(id.to_string())
            .or_default()
            .clone()
    }

    /// Deletes everything of connector `id`'s on disk.
    pub async fn wipe(&self, id: &str) -> io::Result<()> {
        self.rules
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(id);
        self.shared.set(id, None);
        self.dir(id).wipe().await
    }

    /// Deletes the home and tmp of one session's child.
    pub async fn wipe_session(&self, id: &str, session: &str) -> io::Result<()> {
        let (home, _) = self.dir(id).session(session);
        match tokio::fs::remove_dir_all(home.parent().unwrap_or(&home)).await {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    async fn remove_session_folders(&self) {
        let Ok(mut entries) = tokio::fs::read_dir(&self.root).await else {
            return;
        };
        while let Ok(Some(entry)) = entries.next_entry().await {
            let _ = tokio::fs::remove_dir_all(entry.path().join("sessions")).await;
        }
    }

    /// Starts connector `id`'s server in `scope` and connects to it.
    pub async fn open(
        &self,
        id: &str,
        definition: &ConnectorDefinition,
        endpoints: Vec<EndpointRule>,
        scope: &OpenScope,
    ) -> Result<Arc<dyn Upstream>, ConnectorError> {
        let Runtime::McpStdio(stdio) = &definition.runtime else {
            return Err(local("internal", "this isn't a local connector"));
        };
        let kind = Self::runtime_kind(&stdio.package);
        let rt = match self.runtimes.state(kind).await {
            RuntimeState::Ready(rt) => rt,
            other => return Err(runtime_missing(kind, &other)),
        };
        let folders = self.folders(id, definition).await?;
        let env =
            credentials::env_secrets(&*self.secrets, id, &definition.auth).map_err(
                |e| match e {
                    CredentialError::StoreUnavailable(_) => ConnectorError::CredentialStore,
                    other => local(other.code(), other.to_string()),
                },
            )?;
        let dir = self.dir(id);
        let entry = self.installed(&dir, id, &rt, stdio).await?;

        let (home, tmp) = match scope {
            OpenScope::Connector => dir.connection(),
            OpenScope::Session(session) => dir.session(session),
        };
        let (home, tmp) = make_homes(scope, &home, &tmp).await.map_err(|e| {
            local(
                "internal",
                format!("the server's own folders couldn't be made: {e}"),
            )
        })?;

        // Replaces what an earlier open left, which new children read.
        *self
            .rule_cell(id)
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = endpoints;
        self.proxy.rules_changed(id);
        let cell = self.rule_cell(id);
        let rules: RulesFn =
            Arc::new(move || cell.lock().unwrap_or_else(PoisonError::into_inner).clone());
        let lease = self.proxy.lease(id, rules);

        let spec = launch_spec(&Plan {
            stdio,
            rt: &rt,
            entry: &entry,
            pkg: dir.pkg(),
            folders: &folders,
            home,
            tmp,
            proxy_port: self.proxy.port(),
            proxy_url: lease.proxy_url(),
            secrets: env,
        })?;
        let scrub = {
            let (secrets, id, auth) = (
                self.secrets.clone(),
                id.to_string(),
                definition.auth.clone(),
            );
            let proxy_url = lease.proxy_url();
            move |text: &str| scrub(&*secrets, &id, &auth, &proxy_url, text)
        };
        let upstream =
            StdioUpstream::connect(self.launcher.clone(), spec, lease, self.limits, scrub).await?;
        Ok(Arc::new(upstream))
    }

    /// The folders the definition asks for, each as the person approved it,
    /// checked again now: a folder swapped for a link into `~/.ssh` since
    /// then is not one anymore.
    async fn folders(
        &self,
        id: &str,
        definition: &ConnectorDefinition,
    ) -> Result<Vec<Folder>, ConnectorError> {
        let approved = store::folders(&self.db, id).await.map_err(internal)?;
        let mut folders = Vec::new();
        let mut needed = Vec::new();
        for slot in &definition.security.filesystem {
            let path = approved
                .iter()
                .find(|folder| folder.name == slot.name)
                .and_then(|folder| {
                    approve_folder(&folder.path)
                        .ok()
                        .map(|path| (path, folder.write))
                });
            match path {
                Some((path, write)) => folders.push(Folder {
                    name: slot.name.clone(),
                    path,
                    // The person may allow less than the server asks for,
                    // never more.
                    write: slot.write && write,
                }),
                None => needed.push(slot.name.as_str()),
            }
        }
        if needed.is_empty() {
            return Ok(folders);
        }
        Err(local(
            "folders_needed",
            format!("Choose a folder for {}", needed.join(", ")),
        ))
    }

    /// How to start the installed package, installing it first when it isn't.
    /// An install is the saved lock reproduced, or a fresh resolution when
    /// there is no lock yet; its lock is saved when it finishes.
    async fn installed(
        &self,
        dir: &ConnectorDir,
        id: &str,
        rt: &FoundRuntime,
        stdio: &StdioRuntime,
    ) -> Result<Entry, ConnectorError> {
        if let Some(entry) = self.finished_install(dir, id, rt).await? {
            return Ok(entry);
        }
        let one_at_a_time = self
            .installs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(id.to_string())
            .or_default()
            .clone();
        let _one_at_a_time = one_at_a_time.lock().await;
        // Another open may have installed while this one waited.
        if let Some(entry) = self.finished_install(dir, id, rt).await? {
            return Ok(entry);
        }
        let lock = store::lock(&self.db, id).await.map_err(internal)?;
        self.shared.set(id, Some(Install::Running));
        self.shared.changed(id);
        let mut running = Installing {
            shared: &self.shared,
            id,
            finished: false,
        };
        let installed = self
            .install_package(dir, rt, stdio, lock.as_ref().map(|lock| lock.text.as_str()))
            .await;
        running.finished = true;
        match installed {
            Ok(installed) => {
                let saved = store::save_lock(&self.db, id, &installed.lock_text).await;
                self.shared.set(id, None);
                self.shared.changed(id);
                saved.map_err(internal)?;
                Ok(installed.entry())
            }
            Err(e) => {
                let why = e.to_string();
                self.shared.set(id, Some(Install::Failed(why.clone())));
                self.shared.changed(id);
                Err(local("install_failed", why))
            }
        }
    }

    /// The saved way to start the package, once an install finished: its lock
    /// is saved and its folder says how to run it. Anything less is installed
    /// again, which keeps a crash between the two harmless.
    async fn finished_install(
        &self,
        dir: &ConnectorDir,
        id: &str,
        rt: &FoundRuntime,
    ) -> Result<Option<Entry>, ConnectorError> {
        if store::lock(&self.db, id).await.map_err(internal)?.is_none() {
            return Ok(None);
        }
        Ok(package::entry(dir, rt).await)
    }

    async fn install_package(
        &self,
        dir: &ConnectorDir,
        rt: &FoundRuntime,
        stdio: &StdioRuntime,
        lock: Option<&str>,
    ) -> Result<package::Installed, package::PackageError> {
        #[cfg(test)]
        if let Some(sources) = &self.sources {
            return package::install_from(
                sources,
                dir,
                rt,
                &stdio.package,
                stdio.bin.as_deref(),
                lock,
                &*self.launcher,
                &self.proxy,
            )
            .await;
        }
        package::install(
            dir,
            rt,
            &stdio.package,
            stdio.bin.as_deref(),
            lock,
            &*self.launcher,
            &self.proxy,
        )
        .await
    }
}

#[cfg(test)]
impl LocalHost {
    /// A host over `base` that starts nothing, on `runtimes`; packages resolve
    /// through `registry` once a test sets one.
    pub(crate) async fn for_test(
        db: DatabaseConnection,
        secrets: Arc<dyn SecretStore>,
        base: &Path,
        runtimes: Runtimes,
    ) -> Arc<Self> {
        let shared = Arc::new(Shared::default());
        let proxy = EgressProxy::start(
            Arc::new(crate::connectors::egress::SystemResolver),
            record_blocked(&db, notify(&shared)),
        )
        .await
        .expect("the proxy listens on loopback");
        Arc::new(Self::new(
            db,
            secrets,
            Arc::new(crate::connectors::egress::SystemResolver),
            proxy,
            Arc::new(runtimes),
            Arc::new(Seatbelt),
            base.join("connectors"),
            shared,
        ))
    }
}

/// What the proxy does with a host it refused: counts it for the connector,
/// then lets listeners know. Called from the proxy's own task, so the write
/// is spawned. A server can refuse itself a thousand times a second, so the
/// writes are limited by a [`BlockedThrottle`].
/// Tells `shared`'s listeners a connector changed.
fn notify(shared: &Arc<Shared>) -> Changed {
    let shared = shared.clone();
    Arc::new(move |id: &str| shared.changed(id))
}

/// Called with a connector whose blocked hosts changed.
pub(crate) type Changed = Arc<dyn Fn(&str) + Send + Sync>;

/// Writes refused origins to their connector's blocked hosts, throttled,
/// and tells `changed`.
pub(crate) fn record_blocked(db: &DatabaseConnection, changed: Changed) -> OnBlocked {
    let db = db.clone();
    let throttle = Arc::new(Mutex::new(BlockedThrottle::default()));
    Arc::new(move |connector: &str, origin: &str| {
        let admitted = throttle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .admit(connector, origin, Instant::now());
        let Some(times) = admitted else { return };
        let (db, changed) = (db.clone(), changed.clone());
        let (connector, origin) = (connector.to_string(), origin.to_string());
        tokio::spawn(async move {
            match store::record_blocked_times(&db, &connector, &origin, times).await {
                Ok(()) => changed(&connector),
                Err(e) => tracing::debug!("[connectors] couldn't record a blocked host: {e}"),
            }
        });
    })
}

/// How often one refused origin is written down.
const BLOCKED_WRITE_EVERY: Duration = Duration::from_secs(10);
/// How many origins a connector has not had refused before are written down
/// in a minute; the rest of a burst is dropped.
const NEW_BLOCKED_PER_MINUTE: usize = 20;
/// Origins remembered; older ones are forgotten when the list is full.
const BLOCKED_TRACKED: usize = 512;
const BLOCKED_REMEMBERED: Duration = Duration::from_secs(10 * 60);

/// Decides which refusals reach the database and the listeners. An origin's
/// first refusal is written at once; the ones after it are counted here and
/// written together, at most every [`BLOCKED_WRITE_EVERY`], with the next
/// refusal after that. A connector's new origins are limited too.
#[derive(Default)]
struct BlockedThrottle {
    seen: HashMap<(String, String), Seen>,
    /// When each connector's new origins were first refused, the last minute.
    fresh: HashMap<String, VecDeque<Instant>>,
}

struct Seen {
    /// Refused since the last write.
    unwritten: u32,
    written: Instant,
}

impl BlockedThrottle {
    /// How many refusals of `origin` to write down now, if any.
    fn admit(&mut self, connector: &str, origin: &str, now: Instant) -> Option<u32> {
        let key = (connector.to_string(), origin.to_string());
        if let Some(seen) = self.seen.get_mut(&key) {
            seen.unwritten = seen.unwritten.saturating_add(1);
            if now.duration_since(seen.written) < BLOCKED_WRITE_EVERY {
                return None;
            }
            seen.written = now;
            return Some(std::mem::take(&mut seen.unwritten));
        }
        let fresh = self.fresh.entry(connector.to_string()).or_default();
        while fresh
            .front()
            .is_some_and(|at| now.duration_since(*at) >= Duration::from_secs(60))
        {
            fresh.pop_front();
        }
        if fresh.len() >= NEW_BLOCKED_PER_MINUTE {
            return None;
        }
        fresh.push_back(now);
        if self.seen.len() >= BLOCKED_TRACKED {
            self.seen
                .retain(|_, seen| now.duration_since(seen.written) < BLOCKED_REMEMBERED);
        }
        self.seen.insert(
            key,
            Seen {
                unwritten: 0,
                written: now,
            },
        );
        Some(1)
    }
}

fn local(code: &'static str, message: impl Into<String>) -> ConnectorError {
    ConnectorError::Local {
        code,
        message: message.into(),
    }
}

fn internal(e: impl std::fmt::Display) -> ConnectorError {
    local("internal", e.to_string())
}

fn runtime_missing(kind: RuntimeKind, state: &RuntimeState) -> ConnectorError {
    let name = match kind {
        RuntimeKind::Node => "Node",
        RuntimeKind::Uv => "uv",
    };
    let message = match state {
        RuntimeState::Missing {
            need,
            found: Some(found),
        } => format!("Needs {need} (found {found})"),
        RuntimeState::Missing { need, found: None } => format!("Needs {need}"),
        RuntimeState::Installing { .. } => format!("{name} is being installed"),
        RuntimeState::Paused { .. } => format!("The {name} download is paused"),
        RuntimeState::Ready(_) => format!("{name} is ready"),
    };
    local("runtime_missing", message)
}

// -- the child's launch -----------------------------------------------------

/// A folder the person approved for a slot, as the server is given it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Folder {
    name: String,
    path: PathBuf,
    write: bool,
}

/// `value` with each `{folder:<name>}` replaced by the folder's path. `None`
/// when one names a folder that isn't approved.
fn expand(value: &str, folders: &[Folder]) -> Option<String> {
    let mut out = String::new();
    let mut rest = value;
    while let Some((before, after)) = rest.split_once("{folder:") {
        let Some((name, next)) = after.split_once('}') else {
            break;
        };
        let folder = folders.iter().find(|folder| folder.name == name)?;
        out.push_str(before);
        out.push_str(folder.path.to_str()?);
        rest = next;
    }
    out.push_str(rest);
    Some(out)
}

/// What a launch is built from.
struct Plan<'a> {
    stdio: &'a StdioRuntime,
    rt: &'a FoundRuntime,
    entry: &'a Entry,
    pkg: PathBuf,
    folders: &'a [Folder],
    home: PathBuf,
    tmp: PathBuf,
    proxy_port: u16,
    proxy_url: String,
    /// The connector's secrets, as variable names and values.
    secrets: Vec<(String, String)>,
}

/// The server's command line, what it may read and write, and its whole
/// environment: Zwiim's own variables, the definition's, then its secrets.
fn launch_spec(plan: &Plan) -> Result<LaunchSpec, ConnectorError> {
    let needs_folder = || local("folders_needed", "a folder the server needs isn't approved");
    let mut args = vec![plan
        .entry
        .bin_path
        .to_str()
        .ok_or_else(|| internal("the server's path isn't text"))?
        .to_string()];
    for arg in &plan.stdio.args {
        args.push(expand(arg, plan.folders).ok_or_else(needs_folder)?);
    }
    let mut extra = Vec::new();
    for var in &plan.stdio.env {
        extra.push((
            var.name.clone(),
            expand(&var.value, plan.folders).ok_or_else(needs_folder)?,
        ));
    }
    extra.extend(plan.secrets.iter().cloned());

    let mut path_dirs: Vec<PathBuf> = plan
        .entry
        .interpreter
        .parent()
        .map(Path::to_path_buf)
        .into_iter()
        .collect();
    if matches!(plan.stdio.package, Package::Npm { .. }) {
        path_dirs.push(plan.pkg.join("node_modules/.bin"));
    }

    // Node runs from its own folder; a Python lives in the package folder
    // and the folder the Pythons were fetched into, which the entry names.
    let mut read = plan.entry.read.clone();
    if plan.rt.kind == RuntimeKind::Node {
        read.push(plan.rt.root.clone());
    }
    let mut read_write = vec![plan.home.clone(), plan.tmp.clone()];
    let mut read_only_folders = Vec::new();
    for folder in plan.folders {
        if folder.write {
            read_write.push(folder.path.clone());
        } else {
            read_only_folders.push(folder.path.clone());
        }
    }
    Ok(LaunchSpec {
        program: plan.entry.interpreter.clone(),
        args,
        cwd: plan.home.clone(),
        read,
        read_write,
        read_only_folders,
        proxy_port: plan.proxy_port,
        env: child_env(&plan.home, &plan.tmp, &path_dirs, &plan.proxy_url, &extra),
        allow_subprocesses: false,
    })
}

/// Makes the child's own folders and returns them as the sandbox sees them.
/// A session's start empty. A connection's home is kept between runs; its
/// tmp starts empty.
async fn make_homes(scope: &OpenScope, home: &Path, tmp: &Path) -> io::Result<(PathBuf, PathBuf)> {
    if let OpenScope::Session(_) = scope {
        if let Some(own) = home.parent() {
            let _ = tokio::fs::remove_dir_all(own).await;
        }
    }
    let _ = tokio::fs::remove_dir_all(tmp).await;
    tokio::fs::create_dir_all(home).await?;
    tokio::fs::create_dir_all(tmp).await?;
    Ok((
        tokio::fs::canonicalize(home).await?,
        tokio::fs::canonicalize(tmp).await?,
    ))
}

/// `text` without the connector's secrets and the proxy's credential.
fn scrub(
    secrets: &dyn SecretStore,
    connector_id: &str,
    auth: &crate::connectors::definition::Auth,
    proxy_url: &str,
    text: &str,
) -> String {
    let mut text = credentials::redact(secrets, connector_id, auth, text);
    text = text.replace(proxy_url, "<proxy>");
    if let Some(token) = proxy_url
        .strip_prefix("http://zwiim:")
        .and_then(|rest| rest.split_once('@'))
        .map(|(token, _)| token)
    {
        text = text.replace(token, "<token>");
    }
    text
}

// -- the running server ------------------------------------------------------

/// The child and its proxy lease, shared with the watchdog.
struct Process {
    child: Mutex<Option<seatbelt::Child>>,
    lease: Mutex<Option<ProxyLease>>,
    /// Why Zwiim ended the child, once it did.
    stopped: Mutex<Option<&'static str>>,
}

impl Process {
    fn lock<T>(cell: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        cell.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Kills the child's group, then revokes its lease. Both stay done.
    async fn stop(&self, why: Option<&'static str>) {
        if let Some(why) = why {
            *Self::lock(&self.stopped) = Some(why);
        }
        let child = Self::lock(&self.child).take();
        if let Some(child) = child {
            child.kill().await;
        }
        Self::lock(&self.lease).take();
    }

    fn check(&self) -> Result<(), ConnectorError> {
        if let Some(why) = *Self::lock(&self.stopped) {
            return Err(ConnectorError::Transport(why.to_string()));
        }
        let mut child = Self::lock(&self.child);
        let running = child.as_mut().is_some_and(|child| !child.has_exited());
        running.then_some(()).ok_or(ConnectorError::Closed)
    }

    fn over(&self, limit: u64) -> bool {
        Self::lock(&self.child)
            .as_ref()
            .and_then(|child| child.rss_bytes())
            .is_some_and(|used| used > limit)
    }
}

/// An MCP server running as a sandboxed child.
pub struct StdioUpstream {
    inner: McpUpstream,
    process: Arc<Process>,
    watchdog: JoinHandle<()>,
}

type Reader = Box<dyn AsyncRead + Send + Unpin>;
type Writer = Box<dyn AsyncWrite + Send + Unpin>;

impl StdioUpstream {
    /// Starts the server and negotiates a version with it. `open` is called
    /// once per attempt, so a server that needs a second connection gets a
    /// fresh child, and the one before it is killed.
    async fn connect(
        launcher: Arc<dyn Launch>,
        spec: LaunchSpec,
        lease: ProxyLease,
        limits: Limits,
        scrub: impl Fn(&str) -> String,
    ) -> Result<Self, ConnectorError> {
        let process = Arc::new(Process {
            child: Mutex::new(None),
            lease: Mutex::new(Some(lease)),
            stopped: Mutex::new(None),
        });
        let refused: Mutex<Option<LaunchError>> = Mutex::new(None);
        let open = || -> (Reader, Writer) {
            match launcher.launch(&spec) {
                Ok(mut child) => {
                    let (stdout, stdin) = child.stdio();
                    // An earlier attempt's child is dropped, which kills it.
                    *Process::lock(&process.child) = Some(child);
                    (Box::new(stdout), Box::new(stdin))
                }
                Err(e) => {
                    *Process::lock(&refused) = Some(e);
                    (Box::new(tokio::io::empty()), Box::new(tokio::io::sink()))
                }
            }
        };
        let connected =
            tokio::time::timeout(SERVICE_TIMEOUT, McpUpstream::connect_stdio(&open)).await;
        let error = match connected {
            Ok(Ok(inner)) => {
                let watching = process.clone();
                let watchdog = tokio::spawn(async move {
                    let mut tick = tokio::time::interval(limits.every);
                    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    loop {
                        tick.tick().await;
                        if watching.over(limits.memory) {
                            watching.stop(Some(TOO_MUCH_MEMORY)).await;
                            return;
                        }
                    }
                });
                return Ok(Self {
                    inner,
                    process,
                    watchdog,
                });
            }
            Ok(Err(e)) => e,
            Err(_) => ConnectorError::Transport("the server didn't answer in time".into()),
        };
        if let Some(launch) = Process::lock(&refused).take() {
            return Err(match launch {
                LaunchError::Unsupported(why) => local("stdio_requires_sandbox", why.to_string()),
                other => local("launch_failed", other.to_string()),
            });
        }
        // What it said as it failed is the best reason there is. Give the
        // pipe a moment to be read before the child goes.
        tokio::time::sleep(Duration::from_millis(100)).await;
        let said = Process::lock(&process.child)
            .as_ref()
            .map(|child| child.stderr_tail())
            .unwrap_or_default();
        process.stop(None).await;
        let said = scrub(&said);
        let said = last_chars(said.trim(), STDERR_CHARS);
        Err(if said.is_empty() {
            error
        } else {
            ConnectorError::Transport(format!("{error}. The server said: {said}"))
        })
    }
}

/// The last `n` characters of `text`.
fn last_chars(text: &str, n: usize) -> &str {
    let start = text
        .char_indices()
        .rev()
        .nth(n.saturating_sub(1))
        .map_or(0, |(at, _)| at);
    &text[start..]
}

#[async_trait]
impl Upstream for StdioUpstream {
    async fn list_tools(&self) -> Result<ToolListing, ConnectorError> {
        self.process.check()?;
        self.inner.list_tools().await
    }

    async fn call(
        &self,
        call: UpstreamCall,
        dispatch: &DispatchMark,
    ) -> Result<CallOutput, CallFailure> {
        // A server that has ended got nothing: the gateway may open another
        // and send the call there.
        self.process.check().map_err(CallFailure::NotSent)?;
        self.inner.call(call, dispatch).await
    }

    async fn probe(&self) -> Result<(), ConnectorError> {
        self.process.check()?;
        self.inner.probe().await
    }

    fn tool_changes(&self) -> watch::Receiver<u64> {
        self.inner.tool_changes()
    }

    /// Kills the child's group first, so nothing it was doing goes on, then
    /// closes the session. Whatever was in flight ends with an error.
    async fn shutdown(&self, reason: ShutdownReason) -> Result<(), ConnectorError> {
        self.watchdog.abort();
        self.process.stop(None).await;
        match tokio::time::timeout(CLOSE_WAIT, self.inner.shutdown(reason)).await {
            Ok(result) => result,
            Err(_) => Ok(()),
        }
    }
}

impl Drop for StdioUpstream {
    fn drop(&mut self) {
        // The child's own drop kills its group.
        self.watchdog.abort();
    }
}

#[cfg(test)]
pub(crate) mod tests;
