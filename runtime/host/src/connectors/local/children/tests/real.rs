//! A local connector end to end: installed from a fixture registry, run under
//! Seatbelt, called through the gateway. Each test prints why and passes when
//! this machine has no Node new enough.

use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::Map;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;
use crate::connectors::credentials::save_secrets;
use crate::connectors::grants::{self, Fallback, Scope};
use crate::connectors::local::package::tests::install::{
    integrity, manifest, tarball, Registry, VERSION,
};
use crate::connectors::runtime::{CallSession, Connectors, McpFactory, NoCards};
use crate::connectors::store::{self, ConnectorStatus, RevocationStep};
use crate::connectors::upstream::CallOutput;

const SERVER: &str = include_str!("../../../../../tests/fixtures/stdio-mcp/server.mjs");

struct Rig {
    _tmp: tempfile::TempDir,
    base: PathBuf,
    db: AppDatabase,
    secrets: Arc<MemorySecrets>,
    registry: Registry,
    host: Arc<LocalHost>,
    connectors: Arc<Connectors>,
    id: String,
    definition: ConnectorDefinition,
}

impl Rig {
    /// The fixture as a stored connector, not yet validated. `edit` changes
    /// its definition, `limits` the memory watch.
    async fn start(edit: impl FnOnce(&mut Value), limits: Option<Limits>) -> Option<Self> {
        let tmp = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(tmp.path()).unwrap();
        let bytes = tarball(&[
            (
                "package.json",
                &manifest(VERSION, json!({ "type": "module" })),
            ),
            ("cli.js", SERVER),
        ]);
        let pin = integrity(&bytes);
        let registry = Registry::start(bytes, pin.clone()).await;
        let definition = stdio_definition("fixture_c1", |def| {
            def["runtime"]["package"]["integrity"] = json!(pin);
            edit(def);
        });
        let db = fresh_in_memory_db().await;
        let secrets = Arc::new(MemorySecrets::default());
        let (host, connectors) = Self::build(&db, &secrets, &base, &registry, limits).await?;
        save_definition(&db.conn, &definition).await.unwrap();
        let id = create_connector(&db.conn, &definition.id, "Work", CredentialStore::Keychain)
            .await
            .unwrap()
            .id;
        Some(Self {
            _tmp: tmp,
            base,
            db,
            secrets,
            registry,
            host,
            connectors,
            id,
            definition,
        })
    }

    /// A Host's worth of local connectors over `base`. `None`, with the
    /// reason printed, without a Node new enough.
    async fn build(
        db: &AppDatabase,
        secrets: &Arc<MemorySecrets>,
        base: &Path,
        registry: &Registry,
        limits: Option<Limits>,
    ) -> Option<(Arc<LocalHost>, Arc<Connectors>)> {
        let runtimes = Arc::new(Runtimes::new(
            base.join("runtimes"),
            std::env::var_os("PATH"),
        ));
        let RuntimeState::Ready(_) = runtimes.state(RuntimeKind::Node).await else {
            eprintln!("skipped: no Node at the minimum version on PATH");
            return None;
        };
        let shared = Arc::new(Shared::default());
        let proxy = EgressProxy::start(
            Arc::new(SystemResolver),
            record_blocked(&db.conn, notify(&shared)),
        )
        .await
        .unwrap();
        let mut host = LocalHost::new(
            db.conn.clone(),
            secrets.clone(),
            Arc::new(SystemResolver),
            proxy,
            runtimes,
            Arc::new(Seatbelt),
            base.join("connectors"),
            shared,
        );
        host.sources = Some(registry.sources());
        if let Some(limits) = limits {
            host.limits = limits;
        }
        let host = Arc::new(host);
        let connectors = Arc::new(Connectors::new(
            db.conn.clone(),
            Arc::new(McpFactory::new(
                Arc::new(SystemResolver),
                Some(host.clone()),
            )),
            secrets.clone(),
        ));
        Some((host, connectors))
    }

    /// The Host exits and starts again over the same data.
    async fn restart(&mut self) {
        let (host, connectors) =
            Self::build(&self.db, &self.secrets, &self.base, &self.registry, None)
                .await
                .expect("Node was there a moment ago");
        self.host = host;
        self.connectors = connectors;
    }

    /// Validated, with every tool allowed for every session.
    async fn active(&self) {
        self.connectors.validate(&self.id).await.unwrap();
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

    async fn call(&self, session: &str, tool: &str, arguments: Value) -> CallOutput {
        let session = CallSession {
            session_id: session.into(),
            conversation_id: None,
            workspace_id: None,
            agent: "codex".into(),
            engine: false,
            cards: Arc::new(NoCards),
        };
        let arguments: Map<String, Value> = arguments.as_object().unwrap().clone();
        self.connectors
            .call(&session, &self.id, tool, arguments)
            .await
    }

    /// `(is_error, text)` of a call.
    async fn said(&self, session: &str, tool: &str, arguments: Value) -> (bool, String) {
        let output = self.call(session, tool, arguments).await;
        let text = output.content[0]["text"].as_str().unwrap_or("").to_string();
        (output.is_error, text)
    }

    async fn status(&self) -> ConnectorStatus {
        store::connector(&self.db.conn, &self.id)
            .await
            .unwrap()
            .unwrap()
            .status
    }
}

fn alive(pid: i32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid, 0) == 0 }
}

async fn gone(pid: i32) -> bool {
    for _ in 0..50 {
        if !alive(pid) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    false
}

/// The pids the fixture's `pid` tool reports. A server may not start
/// processes, so its own is the only one.
fn pids(text: &str) -> Vec<i32> {
    text.split(' ').map(|p| p.parse().unwrap()).collect()
}

#[tokio::test]
async fn agent_call_round_trip_through_sandbox() {
    let Some(rig) = Rig::start(|_| {}, None).await else {
        return;
    };
    assert_eq!(rig.host.install_state(&rig.id).await, InstallState::None);

    let changes = rig.connectors.validate(&rig.id).await.unwrap();
    assert!(changes.added.contains(&"echo".to_string()), "{changes:?}");
    assert_eq!(rig.status().await, ConnectorStatus::Active);
    assert_eq!(
        rig.host.install_state(&rig.id).await,
        InstallState::Installed
    );
    assert!(rig.host.dir(&rig.id).pkg().is_dir());
    // The validating child's own folder went with it.
    assert!(!rig.host.dir(&rig.id).session("validate").0.exists());

    let grant = grants::set_grant(
        &rig.db.conn,
        &rig.id,
        Scope::default(),
        Fallback::Ask,
        Fallback::Ask,
    )
    .await
    .unwrap();
    grants::allow_all(&rig.db.conn, grant.id).await.unwrap();
    assert_eq!(
        rig.said("s1", "echo", json!({"text": "hello"})).await,
        (false, "hello".to_string())
    );
    // The session's child has folders of its own, while it runs.
    assert!(rig.host.dir(&rig.id).session("s1").0.is_dir());
}

#[tokio::test]
async fn a_restart_relaunches_without_installing() {
    let Some(mut rig) = Rig::start(|_| {}, None).await else {
        return;
    };
    rig.active().await;
    assert_eq!(rig.registry.tarball_requests(), 1);
    rig.said("s1", "echo", json!({"text": "once"})).await;

    rig.restart().await;
    assert_eq!(
        rig.host.install_state(&rig.id).await,
        InstallState::Installed
    );
    assert_eq!(
        rig.said("s1", "echo", json!({"text": "again"})).await,
        (false, "again".to_string())
    );
    assert_eq!(rig.registry.tarball_requests(), 1);
}

#[tokio::test]
async fn a_failed_install_is_named_and_leaves_nothing_to_run() {
    let Some(rig) = Rig::start(
        |def| def["runtime"]["package"]["integrity"] = json!(integrity(b"what was confirmed")),
        None,
    )
    .await
    else {
        return;
    };
    let err = rig.connectors.validate(&rig.id).await.unwrap_err();
    assert_eq!(err.code(), "install_failed");
    assert_eq!(rig.status().await, ConnectorStatus::Error);
    assert!(matches!(
        rig.host.install_state(&rig.id).await,
        InstallState::Failed(_)
    ));
    assert!(!rig.host.dir(&rig.id).pkg().exists());
}

#[tokio::test]
async fn end_session_kills_the_child_and_deletes_its_folder() {
    let Some(rig) = Rig::start(|_| {}, None).await else {
        return;
    };
    rig.active().await;
    let (_, text) = rig.said("s1", "pid", json!({})).await;
    let pids = pids(&text);
    assert!(pids.iter().all(|pid| alive(*pid)));
    let (other, _) = rig.host.dir(&rig.id).session("s2");
    rig.said("s2", "echo", json!({"text": "x"})).await;

    rig.connectors.end_session("s1").await;

    for pid in pids {
        assert!(gone(pid).await, "process {pid} survived the session");
    }
    assert!(!rig.host.dir(&rig.id).session("s1").0.exists());
    // Another session's child isn't touched.
    assert!(other.is_dir());
    assert_eq!(
        rig.said("s2", "echo", json!({"text": "still"})).await,
        (false, "still".to_string())
    );
}

/// The Host drains while the connectors are still held, so nothing here can
/// lean on a drop: its servers are gone because they were shut down.
#[tokio::test]
async fn a_host_exit_kills_every_server_without_waiting_for_a_drop() {
    for connection in [false, true] {
        let Some(rig) = Rig::start(
            |def| {
                if connection {
                    def["trust"] = json!("catalog_verified");
                    def["runtime"]["state_scope"] = json!("connection");
                }
            },
            None,
        )
        .await
        else {
            return;
        };
        rig.active().await;
        let (_, text) = rig.said("s1", "pid", json!({})).await;
        let pids = pids(&text);
        assert!(pids.iter().all(|pid| alive(*pid)));

        rig.connectors.shutdown().await;

        for pid in pids {
            assert!(
                gone(pid).await,
                "process {pid} survived the exit (connection scope: {connection})"
            );
        }
    }
}

#[tokio::test]
async fn revoking_kills_the_servers_then_deletes_the_files() {
    let Some(rig) = Rig::start(
        |def| {
            def["auth"] = json!({ "kind": "static", "fields": [
                { "name": "token", "placement": "env", "env": "FIXTURE_TOKEN" },
            ] });
        },
        None,
    )
    .await
    else {
        return;
    };
    let values = std::collections::HashMap::from([("token".to_string(), "tok-1".to_string())]);
    save_secrets(&*rig.secrets, &rig.id, &rig.definition.auth, &values).unwrap();
    rig.active().await;
    let (_, text) = rig.said("s1", "pid", json!({})).await;
    let pids = pids(&text);
    assert!(rig.host.dir(&rig.id).root.is_dir());

    rig.connectors.revoke(&rig.id).await.unwrap();

    for pid in pids {
        assert!(gone(pid).await, "process {pid} survived the revoke");
    }
    assert!(!rig.host.dir(&rig.id).root.exists());
    assert!(rig.secrets.names().is_empty());
    let revoked = store::connector(&rig.db.conn, &rig.id)
        .await
        .unwrap()
        .unwrap();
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
}

#[tokio::test]
async fn revoking_during_a_call_ends_the_call_with_an_error() {
    let Some(rig) = Rig::start(|_| {}, None).await else {
        return;
    };
    rig.active().await;
    let rig = Arc::new(rig);
    let running = {
        let rig = rig.clone();
        tokio::spawn(async move { rig.said("s1", "sleep", json!({"ms": 60_000})).await })
    };
    // The call is in the server before the connector goes.
    tokio::time::sleep(Duration::from_millis(1500)).await;

    rig.connectors.revoke(&rig.id).await.unwrap();

    let (is_error, text) = tokio::time::timeout(Duration::from_secs(10), running)
        .await
        .expect("the call ended")
        .unwrap();
    assert!(is_error, "{text}");
    assert!(!rig.host.dir(&rig.id).root.exists());
}

/// The watchdog on a bare child: no install, the fixture run from its own
/// folder.
#[tokio::test]
async fn a_child_over_its_memory_cap_is_killed_and_refuses_calls() {
    let dir = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(dir.path()).unwrap();
    let runtimes = Runtimes::new(base.join("runtimes"), std::env::var_os("PATH"));
    let RuntimeState::Ready(node) = runtimes.state(RuntimeKind::Node).await else {
        eprintln!("skipped: no Node at the minimum version on PATH");
        return;
    };
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/stdio-mcp");
    for folder in ["home", "tmp"] {
        std::fs::create_dir(base.join(folder)).unwrap();
    }
    let proxy = EgressProxy::start(Arc::new(SystemResolver), Arc::new(|_, _| {}))
        .await
        .unwrap();
    let lease = proxy.lease("c1", Arc::new(Vec::new));
    let spec = LaunchSpec {
        program: node.bin.clone(),
        args: vec![fixture.join("server.mjs").display().to_string()],
        cwd: base.join("home"),
        read: vec![node.root.clone(), fixture],
        read_write: vec![base.join("home"), base.join("tmp")],
        read_only_folders: Vec::new(),
        proxy_port: proxy.port(),
        env: child_env(
            &base.join("home"),
            &base.join("tmp"),
            &[node.bin.parent().unwrap().to_path_buf()],
            &lease.proxy_url(),
            &[],
        ),
        allow_subprocesses: false,
    };
    // One byte is over the cap as soon as the watchdog looks.
    let limits = Limits {
        memory: 1,
        every: Duration::from_millis(100),
    };
    let upstream = StdioUpstream::connect(Arc::new(Seatbelt), spec, lease, limits, |s| s.into())
        .await
        .unwrap();

    tokio::time::timeout(Duration::from_secs(10), async {
        while upstream.process.check().is_ok() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the watchdog stopped the child");
    assert_eq!(
        upstream.list_tools().await.unwrap_err(),
        ConnectorError::Transport(TOO_MUCH_MEMORY.into())
    );
    let call = UpstreamCall {
        tool: "echo".into(),
        arguments: json!({"text": "x"}).as_object().unwrap().clone(),
    };
    // Nothing was sent, so the gateway may start another child for the call.
    assert_eq!(
        upstream
            .call(call, &DispatchMark::default())
            .await
            .unwrap_err(),
        CallFailure::NotSent(ConnectorError::Transport(TOO_MUCH_MEMORY.into()))
    );
    // Its proxy credential goes with it, once the group is dead.
    tokio::time::timeout(Duration::from_secs(10), async {
        while upstream.process.lease.lock().unwrap().is_some() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the lease was revoked");
    upstream.shutdown(ShutdownReason::Idle).await.unwrap();
}

#[tokio::test]
async fn the_child_gets_its_secrets_and_approved_folders_and_nothing_else() {
    let notes = tempfile::tempdir().unwrap();
    let notes_path = approve_folder(notes.path()).unwrap();
    std::fs::write(notes_path.join("a.txt"), "approved").unwrap();
    let Some(rig) = Rig::start(
        |def| {
            def["auth"] = json!({ "kind": "static", "fields": [
                { "name": "token", "placement": "env", "env": "FIXTURE_TOKEN" },
            ] });
            def["runtime"]["env"] = json!([{ "name": "NOTES_DIR", "value": "{folder:notes}" }]);
            def["security"]["filesystem"] = json!([{ "name": "notes", "write": false }]);
        },
        None,
    )
    .await
    else {
        return;
    };
    // Not approved, not saved: it can't start.
    let err = rig.connectors.validate(&rig.id).await.unwrap_err();
    assert_eq!(err.code(), "folders_needed");
    store::set_folders(
        &rig.db.conn,
        &rig.id,
        &[("notes".into(), notes_path.clone(), false)],
    )
    .await
    .unwrap();
    let err = rig.connectors.validate(&rig.id).await.unwrap_err();
    assert_eq!(err.code(), "credential_missing");
    let values = std::collections::HashMap::from([("token".to_string(), "tok-1".to_string())]);
    save_secrets(&*rig.secrets, &rig.id, &rig.definition.auth, &values).unwrap();
    rig.active().await;

    let value = |name: &'static str| rig.said("s1", "env_value", json!({ "name": name }));
    assert_eq!(value("FIXTURE_TOKEN").await, (false, "tok-1".to_string()));
    assert_eq!(
        value("NOTES_DIR").await,
        (false, notes_path.display().to_string())
    );
    assert_eq!(value("ZWIIM_HOST_TOKEN").await, (false, String::new()));

    let file = notes_path.join("a.txt").display().to_string();
    assert_eq!(
        rig.said("s1", "read_file", json!({ "path": file })).await,
        (false, "approved".to_string())
    );
    let target = notes_path.join("b.txt").display().to_string();
    let (is_error, _) = rig
        .said("s1", "write_file", json!({ "path": target, "text": "x" }))
        .await;
    assert!(is_error);
    assert!(!notes_path.join("b.txt").exists());
}

/// Answers `GET /hello` with `200 hi` and counts those.
async fn origin() -> (u16, Arc<AtomicUsize>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hits = Arc::new(AtomicUsize::new(0));
    let count = hits.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let count = count.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if buf[..n].starts_with(b"GET /hello ") {
                    count.fetch_add(1, Ordering::SeqCst);
                }
                let _ = stream
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi",
                    )
                    .await;
            });
        }
    });
    (port, hits)
}

#[tokio::test]
async fn a_host_the_server_was_refused_is_listed_and_allowing_it_works_at_once() {
    let Some(rig) = Rig::start(|_| {}, None).await else {
        return;
    };
    rig.active().await;
    let (port, hits) = origin().await;
    let url = format!("http://127.0.0.1:{port}/hello");
    let mut told = rig.connectors.subscribe_changes();

    // Refused, and the origin never saw the request.
    let (is_error, text) = rig.said("s1", "fetch", json!({ "url": url })).await;
    assert!(is_error || !text.starts_with("200"), "{text}");
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    let blocked = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let blocked = store::blocked_hosts(&rig.db.conn, &rig.id).await.unwrap();
            if !blocked.is_empty() {
                return blocked;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the refusal was recorded");
    assert_eq!(blocked[0].origin, format!("https://127.0.0.1:{port}"));
    let mut said = Vec::new();
    while let Ok(id) = told.try_recv() {
        said.push(id);
    }
    assert!(said.contains(&rig.id), "{said:?}");

    // Allowed, the same child gets through on its next connection.
    rig.connectors
        .allow_endpoint(&rig.id, &blocked[0].origin)
        .await
        .unwrap();
    assert_eq!(
        rig.said("s1", "fetch", json!({ "url": url })).await,
        (false, "200 hi".to_string())
    );
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    assert!(store::blocked_hosts(&rig.db.conn, &rig.id)
        .await
        .unwrap()
        .is_empty());

    // Taken back, it is refused again.
    rig.connectors
        .remove_allowed_endpoint(&rig.id, &blocked[0].origin)
        .await
        .unwrap();
    let (is_error, text) = rig.said("s1", "fetch", json!({ "url": url })).await;
    assert!(is_error || !text.starts_with("200"), "{text}");
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    // Only the network class the definition has makes an http origin legal.
    assert_eq!(rig.definition.security.network_class, NetworkClass::Local);
}
