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

/// Installs through the real sandbox, from a registry this test serves.
#[cfg(target_os = "macos")]
mod install {
    use std::sync::Mutex;

    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::connectors::egress::SystemResolver;
    use crate::connectors::local::runtimes::{RuntimeState, Runtimes};
    use crate::connectors::local::seatbelt::Seatbelt;

    const NAME: &str = "fixture-mcp";
    const VERSION: &str = "1.0.0";

    /// An npm package as a tarball: `package/` and the files in it.
    fn tarball(files: &[(&str, &str)]) -> Vec<u8> {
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

    fn integrity(bytes: &[u8]) -> String {
        format!("sha512-{}", STANDARD.encode(sha2::Sha512::digest(bytes)))
    }

    fn manifest(version: &str, extra: Value) -> String {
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

    /// A tiny npm registry for one package. `requests` records every path.
    struct Registry {
        port: u16,
        requests: Arc<Mutex<Vec<String>>>,
    }

    impl Registry {
        /// Serves `tarball` and says its integrity is `claimed`.
        async fn start(tarball: Vec<u8>, claimed: String) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let seen = requests.clone();
            let file = format!("{NAME}-{VERSION}.tgz");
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
            })
            .to_string();
            tokio::spawn(async move {
                loop {
                    let Ok((mut stream, _)) = listener.accept().await else {
                        return;
                    };
                    let (tarball, packument, file, seen) = (
                        tarball.clone(),
                        packument.clone(),
                        file.clone(),
                        seen.clone(),
                    );
                    tokio::spawn(async move {
                        let mut buf = vec![0u8; 8192];
                        let n = stream.read(&mut buf).await.unwrap_or(0);
                        let head = String::from_utf8_lossy(&buf[..n]).into_owned();
                        let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                        seen.lock().unwrap().push(path.clone());
                        let (status, kind, body) = if path.ends_with(&file) {
                            ("200 OK", "application/octet-stream", tarball)
                        } else if path == format!("/{NAME}") {
                            ("200 OK", "application/json", packument.into_bytes())
                        } else {
                            ("404 Not Found", "text/plain", b"no".to_vec())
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

        fn sources(&self) -> Sources {
            let origin = format!("http://127.0.0.1:{}", self.port);
            Sources {
                npm_registry: format!("{origin}/"),
                pypi_index: String::new(),
                rules: vec![EndpointRule::new(&origin, false, NetworkClass::Local).unwrap()],
                // A tarball that fails its integrity check is retried with long
                // waits; a test doesn't wait for them.
                env: vec![("npm_config_fetch_retries".into(), "0".into())],
                read: Vec::new(),
            }
        }

        fn tarball_requests(&self) -> usize {
            self.requests
                .lock()
                .unwrap()
                .iter()
                .filter(|path| path.ends_with(".tgz"))
                .count()
        }
    }

    struct Rig {
        _tmp: tempfile::TempDir,
        dir: ConnectorDir,
        node: FoundRuntime,
        proxy: Arc<EgressProxy>,
    }

    impl Rig {
        /// `None`, with the reason printed, without a usable Node.
        async fn new() -> Option<Self> {
            let tmp = tempfile::tempdir().unwrap();
            let base = std::fs::canonicalize(tmp.path()).unwrap();
            let runtimes = Runtimes::new(base.join("runtimes"), std::env::var_os("PATH"));
            let RuntimeState::Ready(node) = runtimes.state(RuntimeKind::Node).await else {
                eprintln!("skipped: no Node at the minimum version on PATH");
                return None;
            };
            let proxy = EgressProxy::start(Arc::new(SystemResolver), Arc::new(|_, _| {}))
                .await
                .unwrap();
            Some(Self {
                dir: ConnectorDir::at("c1", base.join("connectors").join("c1")),
                _tmp: tmp,
                node,
                proxy,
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
}
