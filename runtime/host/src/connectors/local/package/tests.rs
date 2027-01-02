//! Resolving against fixture JSON in the shape the registries answer with.
//! Nothing here touches the internet.

use serde_json::json;

use super::*;

fn npm_doc() -> Value {
    json!({
        "name": "@acme/files-mcp",
        "version": "1.4.2",
        "description": "Files for agents",
        "bin": { "files-mcp": "dist/cli.js", "files-mcp-admin": "dist/admin.js" },
        "dist": {
            "integrity": "sha512-AAAA",
            "shasum": "da39a3ee5e6b4b0d3255bfef95601890afd80709",
            "tarball": "https://registry.npmjs.org/@acme/files-mcp/-/files-mcp-1.4.2.tgz"
        }
    })
}

fn pypi_doc() -> Value {
    json!({
        "info": { "name": "mcp-server-fetch", "version": "2025.1.0", "summary": "Fetches pages" },
        "urls": [
            { "packagetype": "sdist", "digests": { "sha256": "aa" } },
            { "packagetype": "bdist_wheel", "digests": { "sha256": "BB11" } },
            { "packagetype": "bdist_wheel", "digests": { "sha256": "cc22" } },
            { "packagetype": "bdist_wheel", "digests": { "sha256": "cc22" } }
        ]
    })
}

#[test]
fn npm_resolve_latest() {
    let url = npm_url("@acme/files-mcp", None);
    assert_eq!(
        url.as_str(),
        "https://registry.npmjs.org/@acme%2ffiles-mcp/latest"
    );
    let resolved = parse_npm(&npm_doc(), "@acme/files-mcp", None).unwrap();
    assert_eq!(
        resolved.package,
        Package::Npm {
            name: "@acme/files-mcp".into(),
            version: "1.4.2".into(),
            integrity: "sha512-AAAA".into(),
        }
    );
    assert_eq!(resolved.description.as_deref(), Some("Files for agents"));
    assert_eq!(
        npm_url("plain", Some("1.0.0")).as_str(),
        "https://registry.npmjs.org/plain/1.0.0"
    );
}

#[test]
fn npm_resolve_picks_integrity_and_bins() {
    let resolved = parse_npm(&npm_doc(), "@acme/files-mcp", Some("1.4.2")).unwrap();
    assert_eq!(resolved.bins, ["files-mcp", "files-mcp-admin"]);

    // A string `bin` is one command named like the package, unscoped.
    let mut doc = npm_doc();
    doc["bin"] = json!("dist/cli.js");
    let resolved = parse_npm(&doc, "@acme/files-mcp", None).unwrap();
    assert_eq!(resolved.bins, ["files-mcp"]);

    // An old version with only a sha1 can't be pinned.
    let mut doc = npm_doc();
    doc["dist"] = json!({ "shasum": "da39a3ee5e6b4b0d3255bfef95601890afd80709" });
    assert!(matches!(
        parse_npm(&doc, "@acme/files-mcp", None),
        Err(PackageError::NoIntegrity)
    ));
}

#[test]
fn npm_resolve_refuses_another_package_or_version() {
    assert!(matches!(
        parse_npm(&npm_doc(), "other", None),
        Err(PackageError::Unexpected(_))
    ));
    assert!(matches!(
        parse_npm(&npm_doc(), "@acme/files-mcp", Some("1.4.1")),
        Err(PackageError::Unexpected(_))
    ));
}

#[test]
fn pypi_resolve_wheels_only() {
    assert_eq!(
        pypi_url("mcp-server-fetch", None).as_str(),
        "https://pypi.org/pypi/mcp-server-fetch/json"
    );
    assert_eq!(
        pypi_url("mcp-server-fetch", Some("2025.1.0")).as_str(),
        "https://pypi.org/pypi/mcp-server-fetch/2025.1.0/json"
    );
    // Typed with underscores, answered with the name PyPI uses.
    let resolved = parse_pypi(&pypi_doc(), "MCP_Server_Fetch", Some("2025.1.0")).unwrap();
    assert_eq!(
        resolved.package,
        Package::Pypi {
            name: "mcp-server-fetch".into(),
            version: "2025.1.0".into(),
            sha256: vec!["bb11".into(), "cc22".into()],
        }
    );
    assert_eq!(resolved.bins, ["mcp-server-fetch"]);
    assert_eq!(resolved.description.as_deref(), Some("Fetches pages"));
}

#[test]
fn pypi_without_wheel_is_no_wheel() {
    let mut doc = pypi_doc();
    doc["urls"] = json!([{ "packagetype": "sdist", "digests": { "sha256": "aa" } }]);
    assert!(matches!(
        parse_pypi(&doc, "mcp-server-fetch", None),
        Err(PackageError::NoWheel)
    ));
}

#[test]
fn names_and_versions_are_checked_before_a_request() {
    assert!(matches!(
        check_name(PackageKind::Npm, "../etc"),
        Err(PackageError::BadName(_))
    ));
    assert!(matches!(
        check_name(PackageKind::Pypi, "--index-url"),
        Err(PackageError::BadName(_))
    ));
    assert!(matches!(
        check_version(PackageKind::Npm, "^1.0.0"),
        Err(PackageError::BadVersion(_))
    ));
    assert!(matches!(
        check_version(PackageKind::Pypi, "latest"),
        Err(PackageError::BadVersion(_))
    ));
    assert!(check_version(PackageKind::Npm, "1.2.3-beta.1").is_ok());
    assert!(check_version(PackageKind::Pypi, "2025.1.0").is_ok());
}

#[test]
fn bin_choice_ambiguous() {
    let bins = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();
    // One command: that one.
    assert_eq!(choose_bin("x", &bins(&["serve"]), None).unwrap(), "serve");
    // Several: the one named like the package, scope dropped.
    assert_eq!(
        choose_bin(
            "@acme/files-mcp",
            &bins(&["files-mcp-admin", "files-mcp"]),
            None
        )
        .unwrap(),
        "files-mcp"
    );
    // Several, none named like it: the caller picks.
    match choose_bin("x", &bins(&["a", "b"]), None) {
        Err(PackageError::PickBin(names)) => assert_eq!(names, ["a", "b"]),
        other => panic!("{other:?}"),
    }
    // A given command must exist.
    assert_eq!(choose_bin("x", &bins(&["a", "b"]), Some("b")).unwrap(), "b");
    assert!(matches!(
        choose_bin("x", &bins(&["a"]), Some("z")),
        Err(PackageError::UnknownBin(_))
    ));
    assert!(matches!(
        choose_bin("x", &[], None),
        Err(PackageError::NoBin)
    ));
}

const LOCK: &str = "\
fixture-mcp==1.0.0 \\
    --hash=sha256:aaaa \\
    --hash=sha256:bbbb \\
    --hash=sha256:cccc
helper-lib==2.0 \\
    --hash=sha256:dddd
";

#[test]
fn pin_lock_keeps_only_pinned_hashes_of_the_package() {
    let pinned = ["bbbb".to_string(), "cccc".to_string(), "zzzz".to_string()];
    let out = pin_lock(LOCK, "Fixture_MCP", "1.0.0", &pinned).unwrap();
    assert_eq!(
        out,
        "fixture-mcp==1.0.0 \\\n    --hash=sha256:bbbb \\\n    --hash=sha256:cccc\n\
         helper-lib==2.0 \\\n    --hash=sha256:dddd\n"
    );
    // Pinning what is already pinned changes nothing.
    assert_eq!(
        pin_lock(&out, "fixture-mcp", "1.0.0", &pinned).unwrap(),
        out
    );
}

#[test]
fn pin_lock_refuses_what_isnt_the_pin() {
    let pinned = ["bbbb".to_string()];
    let refused = |lock: &str, name: &str, version: &str, pinned: &[String]| {
        matches!(
            pin_lock(lock, name, version, pinned),
            Err(PackageError::Mismatch(_))
        )
    };
    // No hash of the package is pinned.
    assert!(refused(LOCK, "fixture-mcp", "1.0.0", &["eeee".to_string()]));
    // Another version, or another package.
    assert!(refused(LOCK, "fixture-mcp", "1.0.1", &pinned));
    assert!(refused(LOCK, "missing", "1.0.0", &pinned));
    // A dependency's hashes are nobody's pin.
    assert!(refused(LOCK, "helper-lib", "2.0", &pinned));
}

#[test]
fn console_scripts_are_read_from_entry_points() {
    let points = "[gui_scripts]\nwindowed = a:b\n\n[console_scripts]\n# comment\nserve = a:main\nadmin=a:admin\n\n[other]\nx = y\n";
    assert_eq!(console_scripts_of(points), ["admin", "serve"]);
    assert!(console_scripts_of("").is_empty());
}

/// Installs through the real sandbox, from a registry this test serves.
#[cfg(target_os = "macos")]
pub(crate) mod install {
    use std::sync::Mutex;

    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::connectors::egress::SystemResolver;
    use crate::connectors::local::runtimes::{RuntimeState, Runtimes};
    use crate::connectors::local::seatbelt::Seatbelt;

    pub(crate) const NAME: &str = "fixture-mcp";
    pub(crate) const VERSION: &str = "1.0.0";

    /// An npm package as a tarball: `package/` and the files in it.
    pub(crate) fn tarball(files: &[(&str, &str)]) -> Vec<u8> {
        let mut tar = tar::Builder::new(Vec::new());
        for (path, contents) in files {
            let mut header = tar::Header::new_gnu();
            header.set_size(contents.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            tar.append_data(&mut header, format!("package/{path}"), contents.as_bytes())
                .unwrap();
        }
        let tar = tar.into_inner().unwrap();
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut gz, &tar).unwrap();
        gz.finish().unwrap()
    }

    pub(crate) fn integrity(bytes: &[u8]) -> String {
        format!("sha512-{}", STANDARD.encode(sha2::Sha512::digest(bytes)))
    }

    pub(crate) fn manifest(version: &str, extra: Value) -> String {
        let mut manifest = json!({
            "name": NAME,
            "version": version,
            "bin": { NAME: "cli.js" },
        });
        manifest
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        manifest.to_string()
    }

    /// The good tarball: a command that does nothing.
    fn package_tarball() -> Vec<u8> {
        tarball(&[
            ("package.json", &manifest(VERSION, json!({}))),
            ("cli.js", "console.log('hi');\n"),
        ])
    }

    /// A tarball whose `postinstall` would leave a file behind.
    fn marker_tarball() -> Vec<u8> {
        let scripts = json!({ "scripts": { "postinstall": "touch postinstall-ran" } });
        tarball(&[
            ("package.json", &manifest(VERSION, scripts)),
            ("cli.js", "console.log('hi');\n"),
        ])
    }

    /// A tiny HTTP server for fixtures. `answer` gets the port and the path
    /// and returns the content type and body, or `None` for a 404.
    /// `requests` records every path.
    struct Server {
        port: u16,
        requests: Arc<Mutex<Vec<String>>>,
    }

    type Answer = dyn Fn(u16, &str) -> Option<(&'static str, Vec<u8>)> + Send + Sync;

    impl Server {
        async fn start(answer: Arc<Answer>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let seen = requests.clone();
            tokio::spawn(async move {
                loop {
                    let Ok((mut stream, _)) = listener.accept().await else {
                        return;
                    };
                    let (answer, seen) = (answer.clone(), seen.clone());
                    tokio::spawn(async move {
                        let mut buf = vec![0u8; 8192];
                        let n = stream.read(&mut buf).await.unwrap_or(0);
                        let head = String::from_utf8_lossy(&buf[..n]).into_owned();
                        let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                        seen.lock().unwrap().push(path.clone());
                        let (status, kind, body) = match answer(port, &path) {
                            Some((kind, body)) => ("200 OK", kind, body),
                            None => ("404 Not Found", "text/plain", b"no".to_vec()),
                        };
                        let head = format!(
                            "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = stream.write_all(head.as_bytes()).await;
                        let _ = stream.write_all(&body).await;
                    });
                }
            });
            Self { port, requests }
        }

        fn origin_rule(&self) -> EndpointRule {
            let origin = format!("http://127.0.0.1:{}", self.port);
            EndpointRule::new(&origin, false, NetworkClass::Local).unwrap()
        }

        fn requests_ending(&self, suffix: &str) -> usize {
            self.requests
                .lock()
                .unwrap()
                .iter()
                .filter(|path| path.ends_with(suffix))
                .count()
        }
    }

    /// A registry for one npm package.
    pub(crate) struct Registry(Server);

    impl Registry {
        /// Serves `tarball` and says its integrity is `claimed`.
        pub(crate) async fn start(tarball: Vec<u8>, claimed: String) -> Self {
            let file = format!("{NAME}-{VERSION}.tgz");
            Self(
                Server::start(Arc::new(move |port, path| {
                    if path.ends_with(&file) {
                        return Some(("application/octet-stream", tarball.clone()));
                    }
                    (path == format!("/{NAME}")).then(|| {
                        let packument = json!({
                            "name": NAME,
                            "dist-tags": { "latest": VERSION },
                            "versions": { VERSION: {
                                "name": NAME,
                                "version": VERSION,
                                "bin": { NAME: "cli.js" },
                                "dist": {
                                    "tarball": format!("http://127.0.0.1:{port}/{NAME}/-/{file}"),
                                    "integrity": claimed,
                                },
                            }},
                        });
                        ("application/json", packument.to_string().into_bytes())
                    })
                }))
                .await,
            )
        }

        pub(crate) fn sources(&self) -> Sources {
            Sources {
                npm_registry: format!("http://127.0.0.1:{}/", self.0.port),
                pypi_index: String::new(),
                rules: vec![self.0.origin_rule()],
                // A tarball that fails its integrity check is retried with long
                // waits; a test doesn't wait for them.
                env: vec![("npm_config_fetch_retries".into(), "0".into())],
                read: Vec::new(),
            }
        }

        pub(crate) fn tarball_requests(&self) -> usize {
            self.0.requests_ending(".tgz")
        }
    }

    struct Rig {
        _tmp: tempfile::TempDir,
        dir: ConnectorDir,
        node: FoundRuntime,
        proxy: Arc<EgressProxy>,
        /// Hosts the proxy reported as refused.
        blocked: Arc<Mutex<Vec<String>>>,
    }

    impl Rig {
        /// `None`, with the reason printed, without a usable Node.
        async fn new() -> Option<Self> {
            let tmp = tempfile::tempdir().unwrap();
            let base = zwiim_platform::paths::resolve(tmp.path()).unwrap();
            let runtimes = Runtimes::new(base.join("runtimes"), std::env::var_os("PATH"));
            let RuntimeState::Ready(node) = runtimes.state(RuntimeKind::Node).await else {
                eprintln!("skipped: no Node at the minimum version on PATH");
                return None;
            };
            let blocked: Arc<Mutex<Vec<String>>> = Arc::default();
            let seen = blocked.clone();
            let proxy = EgressProxy::start(
                Arc::new(SystemResolver),
                Arc::new(move |_, origin| seen.lock().unwrap().push(origin.to_string())),
            )
            .await
            .unwrap();
            Some(Self {
                dir: ConnectorDir::at("c1", base.join("connectors").join("c1")),
                _tmp: tmp,
                node,
                proxy,
                blocked,
            })
        }

        async fn install(
            &self,
            registry: &Registry,
            integrity: &str,
            lock: Option<&str>,
        ) -> Result<Installed, PackageError> {
            let pin = Package::Npm {
                name: NAME.into(),
                version: VERSION.into(),
                integrity: integrity.into(),
            };
            install_from(
                &registry.sources(),
                &self.dir,
                &self.node,
                &pin,
                None,
                lock,
                &Seatbelt,
                &self.proxy,
            )
            .await
        }

        /// Names in the connector's folder.
        fn entries(&self) -> Vec<String> {
            let mut names: Vec<String> = std::fs::read_dir(&self.dir.root)
                .map(|entries| {
                    entries
                        .flatten()
                        .map(|e| e.file_name().to_string_lossy().into_owned())
                        .collect()
                })
                .unwrap_or_default();
            names.sort();
            names
        }
    }

    #[tokio::test]
    async fn npm_install_pins_and_locks() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = package_tarball();
        let pin = integrity(&bytes);
        let registry = Registry::start(bytes, pin.clone()).await;

        let installed = rig.install(&registry, &pin, None).await.unwrap();

        assert_eq!(installed.interpreter, rig.node.bin);
        assert_eq!(
            installed.bin_path,
            rig.dir.pkg().join("node_modules").join(NAME).join("cli.js")
        );
        assert!(installed.bin_path.is_file());
        assert_eq!(installed.read, [rig.dir.pkg()]);
        let lock: Value = serde_json::from_str(&installed.lock_text).unwrap();
        assert_eq!(
            lock.pointer(&format!("/packages/node_modules~1{NAME}/integrity"))
                .and_then(Value::as_str),
            Some(pin.as_str())
        );
        assert_eq!(
            installed.lock_sha256,
            format!(
                "sha256:{:x}",
                Sha256::digest(installed.lock_text.as_bytes())
            )
        );
        // The caches did their job and are gone; so is the build folder.
        assert_eq!(rig.entries(), ["pkg", "python"]);
    }

    #[tokio::test]
    async fn entry_is_found_again_after_a_restart() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = package_tarball();
        let pin = integrity(&bytes);
        let registry = Registry::start(bytes, pin.clone()).await;
        assert_eq!(entry(&rig.dir, &rig.node).await, None);

        let installed = rig.install(&registry, &pin, None).await.unwrap();

        // Nothing but the folder and the runtime: no registry, no lock.
        assert_eq!(entry(&rig.dir, &rig.node).await, Some(installed.entry()));
        // A script moved out of the package isn't one to run.
        let saved = rig.dir.pkg().join(ENTRY_FILE);
        std::fs::write(&saved, r#"{"bin":"../../outside.js","python":false}"#).unwrap();
        assert_eq!(entry(&rig.dir, &rig.node).await, None);
        std::fs::write(&saved, r#"{"bin":"/etc/hosts","python":false}"#).unwrap();
        assert_eq!(entry(&rig.dir, &rig.node).await, None);

        rig.dir.wipe().await.unwrap();
        assert_eq!(entry(&rig.dir, &rig.node).await, None);
    }

    #[tokio::test]
    async fn npm_integrity_mismatch_fails_and_leaves_nothing() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = package_tarball();
        // The registry is consistent with itself; the pin is something else.
        let registry = Registry::start(bytes.clone(), integrity(&bytes)).await;
        let pin = integrity(b"what the user confirmed");

        let error = rig.install(&registry, &pin, None).await.unwrap_err();

        assert!(matches!(error, PackageError::Mismatch(_)), "{error:?}");
        assert!(!rig.dir.pkg().exists());
        assert!(
            rig.entries().iter().all(|n| !n.starts_with(BUILD_PREFIX)),
            "{:?}",
            rig.entries()
        );
    }

    #[tokio::test]
    async fn a_host_an_install_is_refused_is_not_listed_as_blocked() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = package_tarball();
        let registry = Registry::start(bytes.clone(), integrity(&bytes)).await;
        // No rule names the registry, so the proxy refuses npm's requests.
        let mut sources = registry.sources();
        sources.rules.clear();
        let pin = Package::Npm {
            name: NAME.into(),
            version: VERSION.into(),
            integrity: integrity(&bytes),
        };

        let error = install_from(
            &sources, &rig.dir, &rig.node, &pin, None, None, &Seatbelt, &rig.proxy,
        )
        .await
        .unwrap_err();

        assert!(matches!(error, PackageError::Step { .. }), "{error:?}");
        assert!(rig.blocked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn npm_manifest_version_that_differs_fails() {
        let Some(rig) = Rig::new().await else { return };
        // Listed as 1.0.0, but the files inside say 2.0.0.
        let bytes = tarball(&[
            ("package.json", &manifest("2.0.0", json!({}))),
            ("cli.js", ""),
        ]);
        let pin = integrity(&bytes);
        let registry = Registry::start(bytes, pin.clone()).await;

        let error = rig.install(&registry, &pin, None).await.unwrap_err();

        assert!(matches!(error, PackageError::Mismatch(_)), "{error:?}");
        assert!(!rig.dir.pkg().exists());
    }

    #[tokio::test]
    async fn npm_install_runs_no_scripts() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = marker_tarball();
        let pin = integrity(&bytes);
        let registry = Registry::start(bytes, pin.clone()).await;

        let installed = rig.install(&registry, &pin, None).await.unwrap();

        let package = installed.bin_path.parent().unwrap();
        assert!(package.join("package.json").is_file());
        assert!(!package.join("postinstall-ran").exists());
    }

    #[tokio::test]
    async fn reinstall_from_lock_is_identical() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = package_tarball();
        let pin = integrity(&bytes);
        let registry = Registry::start(bytes, pin.clone()).await;
        let first = rig.install(&registry, &pin, None).await.unwrap();

        // The folder is gone, as after a repair; the lock is what's kept.
        rig.dir.wipe().await.unwrap();
        let again = rig
            .install(&registry, &pin, Some(&first.lock_text))
            .await
            .unwrap();

        assert_eq!(again.lock_text, first.lock_text);
        assert_eq!(again.lock_sha256, first.lock_sha256);
        assert!(again.bin_path.is_file());

        // A lock for another tree doesn't install.
        let mut other: Value = serde_json::from_str(&first.lock_text).unwrap();
        other["packages"][format!("node_modules/{NAME}")]["integrity"] = json!(integrity(b"other"));
        let tampered = serde_json::to_string_pretty(&other).unwrap();
        rig.dir.wipe().await.unwrap();
        assert!(rig.install(&registry, &pin, Some(&tampered)).await.is_err());
        assert!(!rig.dir.pkg().exists());
    }

    #[tokio::test]
    async fn leftover_installing_dir_cleaned() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = package_tarball();
        let pin = integrity(&bytes);
        let registry = Registry::start(bytes, pin.clone()).await;
        let stale = rig.dir.root.join(format!("{BUILD_PREFIX}dead"));
        std::fs::create_dir_all(stale.join("node_modules")).unwrap();

        rig.install(&registry, &pin, None).await.unwrap();

        assert!(!stale.exists());
        assert_eq!(rig.entries(), ["pkg", "python"]);
    }

    #[tokio::test]
    async fn failed_install_keeps_cache_and_retry_fetches_nothing_new() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = package_tarball();
        let good = integrity(&bytes);
        let registry = Registry::start(bytes, good.clone()).await;

        // The first attempt downloads the tarball, then fails the pin check.
        rig.install(&registry, &integrity(b"wrong"), None)
            .await
            .unwrap_err();
        assert_eq!(registry.tarball_requests(), 1);
        assert!(rig.dir.root.join("cache/npm").is_dir());
        assert!(!rig.dir.pkg().exists());

        // The retry installs from what the first one kept.
        rig.install(&registry, &good, None).await.unwrap();
        assert_eq!(registry.tarball_requests(), 1);
        assert!(!rig.dir.root.join("cache").exists());
    }

    #[tokio::test]
    async fn wipe_removes_everything_and_repeats() {
        let Some(rig) = Rig::new().await else { return };
        let bytes = package_tarball();
        let pin = integrity(&bytes);
        let registry = Registry::start(bytes, pin.clone()).await;
        rig.install(&registry, &pin, None).await.unwrap();

        rig.dir.wipe().await.unwrap();
        rig.dir.wipe().await.unwrap();

        assert!(!rig.dir.root.exists());
    }

    #[tokio::test]
    async fn wrong_runtime_is_refused() {
        let Some(rig) = Rig::new().await else { return };
        let pin = Package::Pypi {
            name: "x".into(),
            version: "1.0".into(),
            sha256: vec!["a".repeat(64)],
        };
        let registry = Registry::start(Vec::new(), String::new()).await;
        let error = install_from(
            &registry.sources(),
            &rig.dir,
            &rig.node,
            &pin,
            None,
            None,
            &Seatbelt,
            &rig.proxy,
        )
        .await
        .unwrap_err();
        assert!(matches!(error, PackageError::WrongRuntime(..)), "{error:?}");
    }

    // -- PyPI, with uv --

    const DIST: &str = "fixture-mcp";
    const WHEEL: &str = "fixture_mcp-1.0.0-py3-none-any.whl";

    /// A wheel with one module and one command.
    fn wheel() -> Vec<u8> {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        let info = "fixture_mcp-1.0.0.dist-info";
        let files = [
            (
                "fixture_mcp/__init__.py".to_string(),
                "def main():\n    print('hi')\n".to_string(),
            ),
            (
                format!("{info}/METADATA"),
                format!("Metadata-Version: 2.1\nName: {DIST}\nVersion: 1.0.0\n"),
            ),
            (
                format!("{info}/WHEEL"),
                "Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n"
                    .to_string(),
            ),
            (
                format!("{info}/entry_points.txt"),
                format!("[console_scripts]\n{DIST} = fixture_mcp:main\n"),
            ),
            (format!("{info}/RECORD"), String::new()),
        ];
        for (path, contents) in files {
            zip.start_file(path, options).unwrap();
            zip.write_all(contents.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    /// A simple index for the one package, which says its wheel has `claimed`
    /// as its hash.
    async fn index(wheel: Vec<u8>, claimed: String) -> Server {
        Server::start(Arc::new(move |port, path| {
            if path == format!("/simple/{DIST}/") {
                let page = format!(
                    "<!DOCTYPE html><html><body><a href=\"http://127.0.0.1:{port}/files/{WHEEL}#sha256={claimed}\">{WHEEL}</a></body></html>"
                );
                return Some(("text/html", page.into_bytes()));
            }
            path.ends_with(WHEEL)
                .then(|| ("application/octet-stream", wheel.clone()))
        }))
        .await
    }

    struct UvRig {
        rig: Rig,
        uv: FoundRuntime,
        sources: Sources,
    }

    impl UvRig {
        /// `None`, with the reason printed, unless a uv (`ZWIIM_TEST_UV`) and
        /// a Python (`ZWIIM_TEST_PYTHON`, else Homebrew's) are at hand. The
        /// test's uv is pointed at that Python, so nothing is downloaded.
        async fn new(index: &Server) -> Option<Self> {
            let rig = Rig::new().await?;
            let Some(uv_bin) = std::env::var_os("ZWIIM_TEST_UV").map(PathBuf::from) else {
                eprintln!("skipped: set ZWIIM_TEST_UV to a uv binary to run this");
                return None;
            };
            let python = std::env::var_os("ZWIIM_TEST_PYTHON")
                .map(PathBuf::from)
                .or_else(|| {
                    ["/opt/homebrew/bin/python3", "/usr/local/bin/python3"]
                        .iter()
                        .map(PathBuf::from)
                        .find(|path| path.exists())
                });
            let Some(python) = python else {
                eprintln!("skipped: set ZWIIM_TEST_PYTHON to a Python 3 to run this");
                return None;
            };
            let prefix = std::process::Command::new(&python)
                .args(["-c", "import sys; print(sys.base_prefix)"])
                .output()
                .ok()
                .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string());
            let Some(prefix) = prefix.filter(|prefix| !prefix.is_empty()) else {
                eprintln!("skipped: {} doesn't run", python.display());
                return None;
            };
            let runtimes = Runtimes::new(
                rig.dir.root.join("uv-runtimes"),
                uv_bin.parent().map(|dir| dir.as_os_str().to_owned()),
            );
            let RuntimeState::Ready(uv) = runtimes.state(RuntimeKind::Uv).await else {
                eprintln!("skipped: {} isn't a usable uv", uv_bin.display());
                return None;
            };
            let sources =
                Sources {
                    npm_registry: String::new(),
                    pypi_index: format!("http://127.0.0.1:{}/simple", index.port),
                    rules: vec![index.origin_rule()],
                    env: vec![(
                        "UV_PYTHON".into(),
                        zwiim_platform::paths::resolve(&python)
                            .unwrap()
                            .display()
                            .to_string(),
                    )],
                    // Its folders, and the interpreter by the name it is found
                    // by, whose links uv follows, and the folder of links a
                    // Homebrew one points at, which uv looks into.
                    read: [PathBuf::from(prefix), python.clone()]
                        .into_iter()
                        .chain(std::fs::read_link(&python).ok().and_then(|link| {
                            python.parent()?.join(link).parent()?.canonicalize().ok()
                        }))
                        .collect(),
                };
            Some(Self { rig, uv, sources })
        }

        async fn install(
            &self,
            sha256: Vec<String>,
            lock: Option<&str>,
        ) -> Result<Installed, PackageError> {
            let pin = Package::Pypi {
                name: DIST.into(),
                version: "1.0.0".into(),
                sha256,
            };
            install_from(
                &self.sources,
                &self.rig.dir,
                &self.uv,
                &pin,
                None,
                lock,
                &Seatbelt,
                &self.rig.proxy,
            )
            .await
        }
    }

    #[tokio::test]
    async fn pypi_install_pins_and_locks() {
        let bytes = wheel();
        let hash = sha256_hex(&bytes);
        let index = index(bytes, hash.clone()).await;
        let Some(rig) = UvRig::new(&index).await else {
            return;
        };

        let installed = rig.install(vec![hash.clone()], None).await.unwrap();

        let pkg = rig.rig.dir.pkg();
        assert_eq!(installed.bin_path, pkg.join("venv/bin").join(DIST));
        assert!(installed.bin_path.is_file());
        assert_eq!(installed.interpreter, pkg.join("venv/bin/python"));
        assert_eq!(installed.read, [pkg, rig.rig.dir.python()]);
        assert!(
            installed
                .lock_text
                .contains(&format!("--hash=sha256:{hash}")),
            "{}",
            installed.lock_text
        );
        assert!(installed.lock_text.starts_with(&format!("{DIST}==1.0.0")));
        assert!(!rig.rig.dir.root.join("cache").exists());
    }

    #[tokio::test]
    async fn pypi_wheel_that_isnt_the_pin_fails_and_leaves_nothing() {
        let bytes = wheel();
        let index = index(bytes.clone(), sha256_hex(&bytes)).await;
        let Some(rig) = UvRig::new(&index).await else {
            return;
        };

        let error = rig
            .install(vec![sha256_hex(b"what the user confirmed")], None)
            .await
            .unwrap_err();

        assert!(matches!(error, PackageError::Mismatch(_)), "{error:?}");
        assert!(!rig.rig.dir.pkg().exists());
    }

    #[tokio::test]
    async fn pypi_reinstall_from_lock_is_identical() {
        let bytes = wheel();
        let hash = sha256_hex(&bytes);
        let index = index(bytes, hash.clone()).await;
        let Some(rig) = UvRig::new(&index).await else {
            return;
        };
        let first = rig.install(vec![hash.clone()], None).await.unwrap();

        rig.rig.dir.wipe().await.unwrap();
        let again = rig
            .install(vec![hash.clone()], Some(&first.lock_text))
            .await
            .unwrap();

        assert_eq!(again.lock_text, first.lock_text);
        assert_eq!(again.lock_sha256, first.lock_sha256);

        // The lock names a file the user didn't confirm.
        rig.rig.dir.wipe().await.unwrap();
        let other = first.lock_text.replace(&hash, &sha256_hex(b"other"));
        assert!(rig.install(vec![hash], Some(&other)).await.is_err());
        assert!(!rig.rig.dir.pkg().exists());
    }

    /// The real thing, for a maintainer: resolves `mcp-server-fetch` on PyPI,
    /// installs it with a uv-fetched Python through the real proxy rules, and
    /// starts it under the sandbox. Needs the internet, so it runs only with
    /// `ZWIIM_TEST_REAL_REGISTRY=1` and `ZWIIM_TEST_UV` (a uv binary).
    #[tokio::test]
    async fn real_pypi_install_runs_in_the_sandbox() {
        use crate::connectors::local::seatbelt::{child_env, Launch, LaunchSpec};

        let uv_bin = std::env::var_os("ZWIIM_TEST_UV").map(PathBuf::from);
        let (true, Some(uv_bin)) = (
            std::env::var_os("ZWIIM_TEST_REAL_REGISTRY").is_some(),
            uv_bin,
        ) else {
            eprintln!(
                "skipped: set ZWIIM_TEST_REAL_REGISTRY=1 and ZWIIM_TEST_UV to use the internet"
            );
            return;
        };
        let Some(rig) = Rig::new().await else { return };
        let runtimes = Runtimes::new(
            rig.dir.root.join("uv-runtimes"),
            uv_bin.parent().map(|dir| dir.as_os_str().to_owned()),
        );
        let RuntimeState::Ready(uv) = runtimes.state(RuntimeKind::Uv).await else {
            panic!("{} isn't a usable uv", uv_bin.display());
        };
        let http = registry_client(Arc::new(SystemResolver)).unwrap();
        let resolved = resolve(&http, PackageKind::Pypi, "mcp-server-fetch", None)
            .await
            .unwrap();

        let installed = install(
            &rig.dir,
            &uv,
            &resolved.package,
            None,
            None,
            &Seatbelt,
            &rig.proxy,
        )
        .await
        .unwrap();
        eprintln!("installed {:?}", installed.bin_path);

        let home = rig.dir.root.join("run-home");
        let tmp = rig.dir.root.join("run-tmp");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();
        let spec = LaunchSpec {
            program: installed.interpreter.clone(),
            args: vec![installed.bin_path.display().to_string(), "--help".into()],
            cwd: home.clone(),
            read: installed.read.clone(),
            read_write: vec![home.clone(), tmp.clone()],
            read_only_folders: Vec::new(),
            proxy_port: Some(rig.proxy.port()),
            env: child_env(&home, &tmp, &[], "http://127.0.0.1:9", &[]),
            allow_subprocesses: false,
        };
        let mut child = Seatbelt.launch(&spec).unwrap();
        let status = child.wait().await.unwrap();
        assert!(status.success(), "{status}: {}", child.stderr_tail());

        // And its Python can speak TLS through the proxy: the roots it
        // verifies against have to be readable inside the sandbox.
        let pypi = EndpointRule::new("https://pypi.org", false, NetworkClass::Public).unwrap();
        let lease = rig.proxy.lease("c1", Arc::new(move || vec![pypi.clone()]));
        let fetch = "import urllib.request; print(urllib.request.urlopen('https://pypi.org/simple/', timeout=20).status)";
        let mut spec = spec;
        spec.args = vec!["-c".into(), fetch.into()];
        spec.env = child_env(&home, &tmp, &[], &lease.proxy_url(), &[]);
        let mut child = Seatbelt.launch(&spec).unwrap();
        let status = child.wait().await.unwrap();
        assert!(status.success(), "{status}: {}", child.stderr_tail());
    }

    /// The same for npm: `@modelcontextprotocol/server-memory` from the real
    /// registry over HTTPS through the proxy, started under the sandbox.
    /// Runs only with `ZWIIM_TEST_REAL_REGISTRY=1`.
    #[tokio::test]
    async fn real_npm_install_runs_in_the_sandbox() {
        use crate::connectors::local::seatbelt::{child_env, Launch, LaunchSpec};

        if std::env::var_os("ZWIIM_TEST_REAL_REGISTRY").is_none() {
            eprintln!("skipped: set ZWIIM_TEST_REAL_REGISTRY=1 to use the internet");
            return;
        }
        let Some(rig) = Rig::new().await else { return };
        let http = registry_client(Arc::new(SystemResolver)).unwrap();
        let resolved = resolve(
            &http,
            PackageKind::Npm,
            "@modelcontextprotocol/server-memory",
            None,
        )
        .await
        .unwrap();

        let installed = install(
            &rig.dir,
            &rig.node,
            &resolved.package,
            None,
            None,
            &Seatbelt,
            &rig.proxy,
        )
        .await
        .unwrap();

        let home = rig.dir.root.join("run-home");
        let tmp = rig.dir.root.join("run-tmp");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();
        let mut read = installed.read.clone();
        read.push(rig.node.root.clone());
        let spec = LaunchSpec {
            program: installed.interpreter.clone(),
            args: vec![installed.bin_path.display().to_string()],
            cwd: home.clone(),
            read,
            read_write: vec![home.clone(), tmp.clone()],
            read_only_folders: Vec::new(),
            proxy_port: Some(rig.proxy.port()),
            env: child_env(&home, &tmp, &[], "http://127.0.0.1:9", &[]),
            allow_subprocesses: false,
        };
        let mut child = Seatbelt.launch(&spec).unwrap();
        // The server reads requests from stdin and ends when it closes.
        let (_stdout, stdin) = child.stdio();
        drop(stdin);
        let status = tokio::time::timeout(Duration::from_secs(20), child.wait())
            .await
            .expect("the server ends when its input does")
            .unwrap();
        assert!(status.success(), "{status}: {}", child.stderr_tail());
    }
}
