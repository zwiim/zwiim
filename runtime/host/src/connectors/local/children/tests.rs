//! Opening local connectors: what a launch is built from, the names of what is
//! missing, and (on macOS, with a Node) the real thing: the Node fixture
//! `tests/fixtures/stdio-mcp/server.mjs` packaged as an npm tarball, installed
//! from a local registry and run under Seatbelt. Nothing here touches the
//! internet.

use std::ffi::OsString;
use std::sync::Arc;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::{json, Value};

use super::*;
use crate::connectors::credentials::MemorySecrets;
use crate::connectors::egress::{NetworkClass, SystemResolver};
use crate::connectors::store::{create_connector, save_definition, CredentialStore};
use crate::db::test_helpers::fresh_in_memory_db;
use crate::db::AppDatabase;

/// A local server's definition as a catalog entry would make it; `edit`
/// changes the JSON before it is checked.
pub(crate) fn stdio_definition(id: &str, edit: impl FnOnce(&mut Value)) -> ConnectorDefinition {
    let mut def = json!({
        "zcd_version": 1,
        "id": id,
        "version": "1.0.0",
        "display": { "name": "Fixture" },
        "trust": "user",
        "runtime": {
            "kind": "mcp_stdio",
            "package": {
                "type": "npm",
                "name": "fixture-mcp",
                "version": "1.0.0",
                "integrity": format!("sha512-{}", BASE64.encode([7u8; 64])),
            },
        },
        "auth": { "kind": "none" },
        "security": { "endpoints": [], "network_class": "local" },
        "source": { "kind": "user", "imported_at": "2026-12-04T12:00:00Z" },
    });
    edit(&mut def);
    ConnectorDefinition::parse(&def.to_string()).unwrap()
}

// -- what a launch is built from --------------------------------------------

fn folder(name: &str, path: &str, write: bool) -> Folder {
    Folder {
        name: name.into(),
        path: PathBuf::from(path),
        write,
    }
}

#[test]
fn folder_placeholders_expand_to_approved_paths() {
    let folders = [
        folder("notes", "/data/notes", true),
        folder("a", "/x", false),
    ];
    assert_eq!(
        expand("--root={folder:notes}/sub", &folders).as_deref(),
        Some("--root=/data/notes/sub")
    );
    assert_eq!(
        expand("{folder:a}:{folder:notes}", &folders).as_deref(),
        Some("/x:/data/notes")
    );
    assert_eq!(expand("plain", &folders).as_deref(), Some("plain"));
    assert_eq!(expand("{folder:gone}", &folders), None);
    // Not a placeholder: left as it is.
    assert_eq!(
        expand("{folder:open", &folders).as_deref(),
        Some("{folder:open")
    );
}

fn plan_for(
    def: &ConnectorDefinition,
    folders: &[Folder],
    secrets: Vec<(String, String)>,
) -> LaunchSpec {
    let Runtime::McpStdio(stdio) = &def.runtime else {
        panic!("a local server");
    };
    let rt = FoundRuntime {
        kind: RuntimeKind::Node,
        version: semver::Version::new(24, 6, 0),
        bin: PathBuf::from("/rt/bin/node"),
        root: PathBuf::from("/rt"),
        private: false,
    };
    let entry = Entry {
        bin_path: PathBuf::from("/c/pkg/node_modules/fixture-mcp/cli.js"),
        interpreter: PathBuf::from("/rt/bin/node"),
        read: vec![PathBuf::from("/c/pkg")],
    };
    launch_spec(&Plan {
        stdio,
        rt: &rt,
        entry: &entry,
        pkg: PathBuf::from("/c/pkg"),
        folders,
        home: PathBuf::from("/c/sessions/s1/home"),
        tmp: PathBuf::from("/c/sessions/s1/tmp"),
        proxy_port: 4321,
        proxy_url: "http://zwiim:tok@127.0.0.1:4321".into(),
        secrets,
    })
    .unwrap()
}

#[test]
fn a_launch_gets_only_what_was_approved() {
    let def = stdio_definition("c1", |def| {
        def["runtime"]["args"] = json!(["--root", "{folder:notes}", "--ro={folder:docs}"]);
        def["runtime"]["env"] = json!([{ "name": "NOTES_DIR", "value": "{folder:notes}/x" }]);
        def["security"]["filesystem"] = json!([
            { "name": "notes", "write": true },
            { "name": "docs", "write": false },
        ]);
    });
    let folders = [
        folder("notes", "/data/notes", true),
        folder("docs", "/data/docs", false),
    ];
    let spec = plan_for(
        &def,
        &folders,
        vec![("GITHUB_TOKEN".into(), "tok-secret".into())],
    );

    assert_eq!(spec.program, PathBuf::from("/rt/bin/node"));
    assert_eq!(
        spec.args,
        [
            "/c/pkg/node_modules/fixture-mcp/cli.js",
            "--root",
            "/data/notes",
            "--ro=/data/docs"
        ]
    );
    assert_eq!(spec.cwd, PathBuf::from("/c/sessions/s1/home"));
    assert_eq!(spec.proxy_port, 4321);
    // The runtime and the package to run; the child's own folders and the
    // folder it may write to to read and write; the other one to read.
    assert_eq!(spec.read, [PathBuf::from("/c/pkg"), PathBuf::from("/rt")]);
    assert_eq!(
        spec.read_write,
        [
            PathBuf::from("/c/sessions/s1/home"),
            PathBuf::from("/c/sessions/s1/tmp"),
            PathBuf::from("/data/notes"),
        ]
    );
    assert_eq!(spec.read_only_folders, [PathBuf::from("/data/docs")]);

    let env = |name: &str| {
        spec.env
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    };
    assert_eq!(env("NOTES_DIR"), Some("/data/notes/x"));
    assert_eq!(env("GITHUB_TOKEN"), Some("tok-secret"));
    assert_eq!(env("HTTPS_PROXY"), Some("http://zwiim:tok@127.0.0.1:4321"));
    assert_eq!(env("HOME"), Some("/c/sessions/s1/home"));
    assert_eq!(env("PATH"), Some("/rt/bin:/c/pkg/node_modules/.bin"));
    // Only what Zwiim and the connector set; nothing of the Host's.
    assert_eq!(env("USER"), None);
    assert_eq!(env("ZWIIM_HOST_TOKEN"), None);
}

#[test]
fn a_server_never_writes_where_the_person_allowed_less() {
    let def = stdio_definition("c1", |def| {
        def["runtime"]["args"] = json!(["{folder:notes}"]);
        def["security"]["filesystem"] = json!([{ "name": "notes", "write": true }]);
    });
    // The server asks for write; the approval says read only.
    let spec = plan_for(&def, &[folder("notes", "/data/notes", false)], Vec::new());
    assert_eq!(spec.read_only_folders, [PathBuf::from("/data/notes")]);
    assert!(!spec.read_write.contains(&PathBuf::from("/data/notes")));
}

#[test]
fn the_end_of_a_servers_words_is_kept() {
    assert_eq!(last_chars("abcdef", 3), "def");
    assert_eq!(last_chars("ab", 3), "ab");
    assert_eq!(last_chars("héllo wörld", 5), "wörld");
    assert_eq!(last_chars("", 3), "");
}

// -- what is missing --------------------------------------------------------

/// A folder on a temp `PATH` holding an executable `name` that prints `output`.
fn path_with(name: &str, output: &str) -> (tempfile::TempDir, OsString) {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let script = bin.join(name);
    std::fs::write(&script, format!("#!/bin/sh\necho '{output}'\n")).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    (dir, std::env::join_paths([bin]).unwrap())
}

/// A host over an in-memory database that launches nothing.
struct Unit {
    _tmp: tempfile::TempDir,
    db: AppDatabase,
    host: Arc<LocalHost>,
    shared: Arc<Shared>,
}

impl Unit {
    async fn new(path: Option<OsString>) -> Self {
        Self::with(|base| Runtimes::new(base.join("runtimes"), path)).await
    }

    async fn with(runtimes: impl FnOnce(&Path) -> Runtimes) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(tmp.path()).unwrap();
        let db = fresh_in_memory_db().await;
        let shared = Arc::new(Shared::default());
        let proxy = EgressProxy::start(
            Arc::new(SystemResolver),
            record_blocked(&db.conn, notify(&shared)),
        )
        .await
        .unwrap();
        let host = LocalHost::new(
            db.conn.clone(),
            Arc::new(MemorySecrets::default()),
            Arc::new(SystemResolver),
            proxy,
            Arc::new(runtimes(&base)),
            Arc::new(Seatbelt),
            base.join("connectors"),
            shared.clone(),
        );
        Self {
            _tmp: tmp,
            db,
            host: Arc::new(host),
            shared,
        }
    }

    /// A stored connector of `def`; its id.
    async fn connector(&self, def: &ConnectorDefinition) -> String {
        save_definition(&self.db.conn, def).await.unwrap();
        create_connector(&self.db.conn, &def.id, "Work", CredentialStore::Keychain)
            .await
            .unwrap()
            .id
    }

    async fn open(&self, id: &str, def: &ConnectorDefinition) -> (&'static str, String) {
        match self
            .host
            .open(id, def, Vec::new(), &OpenScope::Connector)
            .await
        {
            Err(ConnectorError::Local { code, message }) => (code, message),
            Err(other) => panic!("{other:?}"),
            Ok(_) => panic!("it started"),
        }
    }
}

#[tokio::test]
async fn missing_runtime_reports_code() {
    let unit = Unit::new(None).await;
    let def = stdio_definition("c1", |_| {});
    let id = unit.connector(&def).await;
    assert_eq!(
        unit.open(&id, &def).await,
        ("runtime_missing", "Needs Node 22.21 or later".to_string())
    );

    // One that is there but too old says what it found.
    let (_dir, old) = path_with("node", "v20.11.0");
    let unit = Unit::new(Some(old)).await;
    let id = unit.connector(&def).await;
    assert_eq!(
        unit.open(&id, &def).await,
        (
            "runtime_missing",
            "Needs Node 22.21 or later (found 20.11.0)".to_string()
        )
    );

    // A PyPI package asks for uv, which this PATH lacks.
    let pypi = stdio_definition("c2", |def| {
        def["runtime"]["package"] = json!({
            "type": "pypi", "name": "mcp-server-fetch", "version": "2025.4.7",
            "sha256": ["ab".repeat(32)],
        });
    });
    let id = unit.connector(&pypi).await;
    assert_eq!(unit.open(&id, &pypi).await.0, "runtime_missing");
}

#[tokio::test]
async fn unapproved_folder_reports_code() {
    let (_dir, node) = path_with("node", "v24.6.0");
    let unit = Unit::new(Some(node)).await;
    let def = stdio_definition("c1", |def| {
        def["runtime"]["args"] = json!(["{folder:notes}"]);
        def["security"]["filesystem"] = json!([
            { "name": "notes", "write": true },
            { "name": "docs", "write": false },
        ]);
    });
    let id = unit.connector(&def).await;
    assert_eq!(
        unit.open(&id, &def).await,
        (
            "folders_needed",
            "Choose a folder for notes, docs".to_string()
        )
    );

    // One approved, one still to go.
    let notes = tempfile::tempdir().unwrap();
    store::set_folders(
        &unit.db.conn,
        &id,
        &[("notes".into(), notes.path().to_path_buf(), true)],
    )
    .await
    .unwrap();
    assert_eq!(
        unit.open(&id, &def).await,
        ("folders_needed", "Choose a folder for docs".to_string())
    );
}

/// A folder approved as a real one and swapped for a link to a place that may
/// not be approved is no longer approved when the server starts.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn a_folder_swapped_for_a_link_to_the_system_is_needed_again() {
    let (_dir, node) = path_with("node", "v24.6.0");
    let unit = Unit::new(Some(node)).await;
    let def = stdio_definition("c1", |def| {
        def["security"]["filesystem"] = json!([{ "name": "notes", "write": false }]);
    });
    let id = unit.connector(&def).await;
    let holder = tempfile::tempdir().unwrap();
    let notes = holder.path().join("notes");
    std::fs::create_dir(&notes).unwrap();
    let approved = approve_folder(&notes).unwrap();
    store::set_folders(&unit.db.conn, &id, &[("notes".into(), approved, false)])
        .await
        .unwrap();

    std::fs::remove_dir(&notes).unwrap();
    std::os::unix::fs::symlink("/System/Library", &notes).unwrap();

    assert_eq!(unit.open(&id, &def).await.0, "folders_needed");
}

// -- install state, blocked hosts, files -------------------------------------

#[tokio::test]
async fn install_state_follows_the_install() {
    let unit = Unit::new(None).await;
    let def = stdio_definition("c1", |_| {});
    let id = unit.connector(&def).await;
    assert_eq!(unit.host.install_state(&id).await, InstallState::None);

    unit.shared.set(&id, Some(Install::Running));
    assert_eq!(unit.host.install_state(&id).await, InstallState::Installing);
    unit.shared
        .set(&id, Some(Install::Failed("no network".into())));
    assert_eq!(
        unit.host.install_state(&id).await,
        InstallState::Failed("no network".into())
    );

    unit.shared.set(&id, None);
    store::save_lock(&unit.db.conn, &id, "{}").await.unwrap();
    assert_eq!(unit.host.install_state(&id).await, InstallState::Installed);
}

#[tokio::test]
async fn a_blocked_host_is_recorded_and_listeners_are_told() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let unit = Unit::new(None).await;
    let def = stdio_definition("c1", |_| {});
    let id = unit.connector(&def).await;
    let (changes, mut told) = tokio::sync::broadcast::channel(8);
    unit.host.attach(changes, broadcast::channel(8).0);

    let lease = unit.host.proxy.lease(&id, Arc::new(Vec::new) as RulesFn);
    let proxy_url = lease.proxy_url();
    let token = proxy_url
        .strip_prefix("http://zwiim:")
        .and_then(|rest| rest.split_once('@'))
        .map(|(token, _)| token)
        .unwrap();
    let auth = BASE64.encode(format!("zwiim:{token}"));
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", unit.host.proxy.port()))
        .await
        .unwrap();
    stream
        .write_all(
            format!(
                "CONNECT api.example.test:443 HTTP/1.1\r\nHost: api.example.test:443\r\n\
                 Proxy-Authorization: Basic {auth}\r\n\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut head = [0u8; 12];
    stream.read_exact(&mut head).await.unwrap();
    assert!(head.starts_with(b"HTTP/1.1 403"), "{head:?}");

    let said = tokio::time::timeout(Duration::from_secs(5), told.recv())
        .await
        .expect("told in time")
        .unwrap();
    assert_eq!(said, id);
    let blocked = store::blocked_hosts(&unit.db.conn, &id).await.unwrap();
    assert_eq!(blocked.len(), 1);
    assert_eq!(blocked[0].origin, "https://api.example.test");
    assert_eq!(blocked[0].count, 1);
}

#[test]
fn a_refused_origin_is_written_once_in_ten_seconds_and_counted_meanwhile() {
    let mut throttle = BlockedThrottle::default();
    let start = Instant::now();
    let at = |seconds: u64| start + Duration::from_secs(seconds);
    assert_eq!(throttle.admit("c1", "https://a.test", at(0)), Some(1));
    // A burst: nothing is written, everything is counted.
    for second in 1..10 {
        for _ in 0..100 {
            assert_eq!(throttle.admit("c1", "https://a.test", at(second)), None);
        }
    }
    // The next refusal after ten seconds writes the count so far, itself too.
    assert_eq!(throttle.admit("c1", "https://a.test", at(10)), Some(901));
    assert_eq!(throttle.admit("c1", "https://a.test", at(11)), None);
    assert_eq!(throttle.admit("c1", "https://a.test", at(20)), Some(2));
    // Another connector's refusal of the same origin is its own.
    assert_eq!(throttle.admit("c2", "https://a.test", at(20)), Some(1));
}

#[test]
fn a_connector_has_twenty_new_origins_a_minute() {
    let mut throttle = BlockedThrottle::default();
    let start = Instant::now();
    let written = |throttle: &mut BlockedThrottle, connector: &str, n: u64, seconds: u64| {
        throttle
            .admit(
                connector,
                &format!("https://h{n}.test"),
                start + Duration::from_secs(seconds),
            )
            .is_some()
    };
    let first: usize = (0..100)
        .filter(|n| written(&mut throttle, "c1", *n, 0))
        .count();
    assert_eq!(first, 20);
    // The dropped ones are not remembered, so they count once there is room.
    assert!(!written(&mut throttle, "c1", 50, 59));
    assert!(written(&mut throttle, "c1", 50, 60));
    // Another connector isn't held back by it.
    assert!(written(&mut throttle, "c2", 0, 0));
    // An origin already written down isn't a new one, whatever the limit.
    assert!(!written(&mut throttle, "c1", 0, 5));
    assert!(written(&mut throttle, "c1", 0, 30));
}

#[tokio::test]
async fn a_burst_of_refusals_makes_a_bounded_number_of_writes_and_announcements() {
    let unit = Unit::new(None).await;
    let def = stdio_definition("c1", |_| {});
    let id = unit.connector(&def).await;
    let (changes, mut told) = tokio::sync::broadcast::channel(4096);
    unit.host.attach(changes, broadcast::channel(8).0);
    let blocked = record_blocked(&unit.db.conn, notify(&unit.shared));

    for _ in 0..1000 {
        blocked(&id, "https://loud.example");
    }
    for n in 0..100 {
        blocked(&id, &format!("https://host{n}.example"));
    }
    // The writes are spawned; let them finish.
    tokio::time::sleep(Duration::from_millis(500)).await;

    let rows = store::blocked_hosts(&unit.db.conn, &id).await.unwrap();
    // The loud origin and 19 more; the rest of the burst was dropped.
    assert_eq!(rows.len(), NEW_BLOCKED_PER_MINUTE);
    let loud = rows.iter().find(|r| r.origin == "https://loud.example");
    assert_eq!(loud.unwrap().count, 1);
    let mut announced = 0;
    while told.try_recv().is_ok() {
        announced += 1;
    }
    assert_eq!(announced, NEW_BLOCKED_PER_MINUTE);
}

#[tokio::test]
async fn taking_back_a_host_closes_the_tunnel_a_child_holds_to_it() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let unit = Unit::new(None).await;
    let origin = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = origin.local_addr().unwrap().port();
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((stream, _)) = origin.accept().await {
            held.push(stream);
        }
    });
    let rule = EndpointRule::new(
        &format!("https://127.0.0.1:{port}"),
        false,
        NetworkClass::Local,
    )
    .unwrap();
    unit.host.set_rules("c1", vec![rule]);
    let cell = unit.host.rule_cell("c1");
    let lease = unit.host.proxy.lease(
        "c1",
        Arc::new(move || cell.lock().unwrap().clone()) as RulesFn,
    );
    let proxy_url = lease.proxy_url();
    let token = proxy_url
        .strip_prefix("http://zwiim:")
        .and_then(|rest| rest.split_once('@'))
        .map(|(token, _)| token)
        .unwrap();
    let auth = BASE64.encode(format!("zwiim:{token}"));
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", unit.host.proxy.port()))
        .await
        .unwrap();
    let target = format!("127.0.0.1:{port}");
    stream
        .write_all(
            format!(
                "CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\
                 Proxy-Authorization: Basic {auth}\r\n\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(stream.read_u8().await.unwrap());
    }
    assert!(head.starts_with(b"HTTP/1.1 200"), "{head:?}");

    unit.host.set_rules("c1", Vec::new());

    let mut byte = [0u8; 1];
    let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut byte))
        .await
        .expect("the tunnel is closed");
    assert!(matches!(read, Ok(0) | Err(_)));
}

#[tokio::test]
async fn wipes_remove_a_session_or_the_whole_connector() {
    let unit = Unit::new(None).await;
    let dir = unit.host.dir("c1");
    for session in ["s1", "s2"] {
        let (home, tmp) = dir.session(session);
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();
    }
    unit.host.wipe_session("c1", "s1").await.unwrap();
    assert!(!dir.session("s1").0.exists());
    assert!(dir.session("s2").0.exists());
    // Again, and for one that never was.
    unit.host.wipe_session("c1", "s1").await.unwrap();
    unit.host.wipe_session("c1", "never").await.unwrap();

    unit.host.wipe("c1").await.unwrap();
    assert!(!dir.root.exists());
    unit.host.wipe("c1").await.unwrap();
}

#[tokio::test]
async fn sessions_a_host_exit_cut_short_are_removed_at_start() {
    let unit = Unit::new(None).await;
    let dir = unit.host.dir("c1");
    let (home, tmp) = dir.session("s1");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::create_dir_all(dir.pkg()).unwrap();

    unit.host.remove_session_folders().await;

    assert!(!dir.root.join("sessions").exists());
    assert!(dir.pkg().exists());
}

// -- the real thing ---------------------------------------------------------

#[cfg(target_os = "macos")]
mod real;

// -- installing a runtime ---------------------------------------------------

/// Runtimes whose only download is an address the guard refuses, so an
/// install fails at once and offline.
pub(crate) fn runtimes_that_cannot_download(base: &Path) -> Runtimes {
    let pin = |kind: &str| {
        format!(
            r#""{kind}": {{"version": "26.1.0", "test": {{"url": "http://127.0.0.1:9/{kind}.tgz", "sha256": "{}"}}}}"#,
            "0".repeat(64)
        )
    };
    let pins: crate::connectors::local::runtimes::Pins =
        serde_json::from_str(&format!("{{{}, {}}}", pin("node"), pin("uv"))).unwrap();
    Runtimes::with_pins(base.join("runtimes"), Some(OsString::new()), pins, "test")
}

#[tokio::test]
async fn a_runtime_install_that_fails_says_why_and_the_next_one_starts_clean() {
    let unit = Unit::with(runtimes_that_cannot_download).await;
    let (changes, _) = broadcast::channel(8);
    let (events, mut moved) = broadcast::channel(8);
    unit.host.attach(changes, events);

    let started = unit.host.start_runtime_install(RuntimeKind::Node).await;
    assert_eq!(
        started.state,
        RuntimeState::Installing {
            done: 0,
            total: None
        }
    );
    // The end is told: missing again, with why.
    let end = loop {
        let event = tokio::time::timeout(Duration::from_secs(5), moved.recv())
            .await
            .expect("told in time")
            .unwrap();
        assert_eq!(event.kind, RuntimeKind::Node);
        if matches!(event.report.state, RuntimeState::Missing { .. }) {
            break event.report;
        }
    };
    let why = end.error.expect("a reason");
    assert!(why.starts_with("Couldn't download node"), "{why}");
    assert_eq!(
        unit.host.runtime_report(RuntimeKind::Node).await.error,
        Some(why)
    );
    // The other runtime is untouched.
    assert_eq!(unit.host.runtime_report(RuntimeKind::Uv).await.error, None);

    // Starting again forgets the reason until it fails again.
    unit.host.start_runtime_install(RuntimeKind::Node).await;
    loop {
        let event = tokio::time::timeout(Duration::from_secs(5), moved.recv())
            .await
            .expect("told in time")
            .unwrap();
        if matches!(event.report.state, RuntimeState::Missing { .. }) {
            assert!(event.report.error.is_some());
            break;
        }
    }
}

#[tokio::test]
async fn a_runtime_that_is_there_installs_nothing() {
    let (_dir, path) = path_with("node", "v24.6.0");
    let unit = Unit::new(Some(path)).await;
    let (events, mut moved) = broadcast::channel(8);
    unit.host.attach(broadcast::channel(8).0, events);
    let report = unit.host.start_runtime_install(RuntimeKind::Node).await;
    assert!(matches!(report.state, RuntimeState::Ready(_)));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(moved.try_recv().is_err());
}
