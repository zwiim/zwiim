//! The profile text, and real children under Seatbelt running the Node
//! fixture `tests/fixtures/stdio-mcp/server.mjs`. Nothing here touches the
//! internet; the real-launch tests print why and pass when this machine has
//! no usable Node.

use super::*;

fn spec_with(read: &[&str], read_write: &[&str], read_only: &[&str]) -> LaunchSpec {
    let paths = |list: &[&str]| list.iter().map(PathBuf::from).collect();
    LaunchSpec {
        program: PathBuf::from("/nonexistent/bin/node"),
        args: vec!["server.mjs".into()],
        cwd: PathBuf::from("/nonexistent/home"),
        read: paths(read),
        read_write: paths(read_write),
        read_only_folders: paths(read_only),
        proxy_port: Some(4321),
        env: vec![("TOKEN".into(), "do-not-print".into())],
        allow_subprocesses: false,
    }
}

#[test]
fn profile_denies_by_default_and_names_the_proxy_port() {
    let text = profile(&spec_with(&["/rt"], &["/work/home"], &["/notes"]));
    assert!(text.starts_with("(version 1)\n(deny default)\n"));
    assert!(text.contains("(allow network-outbound (remote ip \"localhost:4321\"))\n"));
    assert_eq!(text.matches("network-outbound").count(), 1);
    // Writes: the child's own folder and /dev/null, never the read-only one.
    let writes = text.split("(allow file-write*").nth(1).unwrap();
    let writes = writes.split("\n)\n").next().unwrap();
    assert!(writes.contains("(subpath \"/work/home\")"));
    assert!(!writes.contains("/notes"));
    assert!(text.contains("(subpath \"/notes\")"));
}

#[test]
fn profile_without_a_proxy_has_no_network() {
    let mut spec = spec_with(&["/rt"], &["/work/home"], &[]);
    spec.proxy_port = None;
    assert!(!profile(&spec).contains("network"));
}

#[test]
fn profile_quotes_paths() {
    let text = profile(&spec_with(&[], &["/work/we\"ird\\dir"], &[]));
    assert!(
        text.contains("(subpath \"/work/we\\\"ird\\\\dir\")"),
        "{text}"
    );
    // A path with a newline can't be written safely, so no rule is made.
    let text = profile(&spec_with(&[], &["/work/a\nb"], &[]));
    assert!(!text.contains("a\nb"), "{text}");
}

#[test]
fn profile_golden_snippet() {
    let text = profile(&spec_with(&["/rt/node"], &["/work/home"], &[]));
    let expected = r#"(allow process-exec
  (subpath "/nonexistent/bin/node")
  (subpath "/rt/node")
)
(allow signal (target same-sandbox))
(allow file-read*
  (subpath "/usr/lib")
  (subpath "/System/Library")
  (subpath "/private/etc/ssl")
  (literal "/opt/homebrew/etc/openssl@3/openssl.cnf")
  (literal "/usr/local/etc/openssl@3/openssl.cnf")
  (literal "/opt/homebrew/etc/openssl@3/cert.pem")
  (literal "/usr/local/etc/openssl@3/cert.pem")
  (literal "/opt/homebrew/etc/ca-certificates/cert.pem")
  (literal "/usr/local/etc/ca-certificates/cert.pem")
)
"#;
    assert!(text.contains(expected), "{text}");
}

/// The `(allow file-read-metadata ...)` block of a profile.
fn metadata_rules(text: &str) -> &str {
    let block = text.split("(allow file-read-metadata\n").nth(1).unwrap();
    block.split("\n)\n").next().unwrap()
}

#[test]
fn metadata_is_allowed_for_the_folders_above_what_is_allowed_and_nothing_else() {
    let text = profile(&spec_with(&["/rt/node"], &["/work/home"], &["/data/notes"]));
    // Never for everything, and `/` is not listed beyond the root's own name.
    assert!(!text.contains("(allow file-read-metadata)"), "{text}");
    let rules = metadata_rules(&text);
    for above in [
        "/",
        "/rt",
        "/work",
        "/data",
        "/usr",
        "/System",
        "/private/etc",
    ] {
        assert!(
            rules.contains(&format!("(literal \"{above}\")")),
            "{above}: {rules}"
        );
    }
    // Literal only: no folder's contents come with it.
    assert!(!rules.contains("subpath"), "{rules}");
    // What is allowed is read as a whole elsewhere; `/work/home`'s own
    // siblings, the user's folders and keys are not named.
    for other in ["/work/other", "/Users", ".ssh", "/data/notes/"] {
        assert!(!rules.contains(other), "{other}: {rules}");
    }
}

#[test]
fn only_a_launch_that_allows_subprocesses_may_fork() {
    let mut spec = spec_with(&["/rt/node"], &["/work/home"], &[]);
    assert!(!profile(&spec).contains("process-fork"));
    spec.allow_subprocesses = true;
    assert!(profile(&spec).contains("(allow process-fork)\n"));
}

#[test]
fn quote_refuses_what_it_cannot_hold() {
    assert_eq!(quote(Path::new("/a\"b")).unwrap(), "\"/a\\\"b\"");
    assert!(quote(Path::new("/a\tb")).is_none());
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        assert!(quote(Path::new(std::ffi::OsStr::from_bytes(b"/a\xffb"))).is_none());
    }
}

#[test]
fn child_env_is_exactly_the_documented_names() {
    let env = child_env(
        Path::new("/c/home"),
        Path::new("/c/tmp"),
        &[PathBuf::from("/rt/bin"), PathBuf::from("/pkg/.bin")],
        "http://zwiim:t@127.0.0.1:9",
        &[("API_URL".into(), "https://x".into())],
    );
    let get = |name: &str| {
        env.iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
            .unwrap()
    };
    let mut names: Vec<&str> = env.iter().map(|(n, _)| n.as_str()).collect();
    names.sort();
    assert_eq!(
        names,
        [
            "ALL_PROXY",
            "API_URL",
            "HOME",
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "LANG",
            "NODE_OPTIONS",
            "NODE_USE_ENV_PROXY",
            "NO_PROXY",
            "PATH",
            "TMPDIR",
            "UV_CACHE_DIR",
            "UV_NO_CONFIG",
            "http_proxy",
            "https_proxy",
        ]
    );
    assert_eq!(get("PATH"), "/rt/bin:/pkg/.bin");
    assert_eq!(get("HOME"), "/c/home");
    assert_eq!(get("TMPDIR"), "/c/tmp");
    assert_eq!(get("UV_CACHE_DIR"), "/c/tmp/uv-cache");
    assert_eq!(get("NO_PROXY"), "");
    assert_eq!(get("NODE_USE_ENV_PROXY"), "1");
    assert_eq!(get("NODE_OPTIONS"), "--disable-warning=UNDICI-EHPA");
    assert_eq!(get("https_proxy"), "http://zwiim:t@127.0.0.1:9");
}

#[test]
fn child_env_extra_cannot_replace_what_zwiim_sets() {
    let env = child_env(
        Path::new("/h"),
        Path::new("/t"),
        &[],
        "http://p",
        &[
            ("HTTPS_PROXY".into(), "http://elsewhere".into()),
            ("HOME".into(), "/Users/me".into()),
            ("MY_SETTING".into(), "1".into()),
        ],
    );
    let count = |name: &str| env.iter().filter(|(n, _)| n == name).count();
    assert_eq!(count("HTTPS_PROXY"), 1);
    assert_eq!(count("HOME"), 1);
    assert!(env.contains(&("HTTPS_PROXY".into(), "http://p".into())));
    assert!(env.contains(&("HOME".into(), "/h".into())));
    assert!(env.contains(&("MY_SETTING".into(), "1".into())));
}

#[test]
fn debug_of_a_spec_hides_env_values() {
    let shown = format!("{:?}", spec_with(&[], &[], &[]));
    assert!(shown.contains("TOKEN"));
    assert!(!shown.contains("do-not-print"));
}

#[test]
fn relative_program_is_refused() {
    let mut spec = spec_with(&[], &[], &[]);
    spec.program = PathBuf::from("node");
    match launch(&spec) {
        Err(LaunchError::RelativeProgram(_)) | Err(LaunchError::Unsupported(_)) => {}
        other => panic!("expected a refusal, got {:?}", other.err()),
    }
}

#[cfg(not(target_os = "macos"))]
#[test]
fn unsupported_reason_off_macos() {
    assert_eq!(
        supported().unwrap_err(),
        Unsupported("Local connectors need macOS")
    );
    let spec = spec_with(&[], &[], &[]);
    assert!(matches!(launch(&spec), Err(LaunchError::Unsupported(_))));
}

#[cfg(target_os = "macos")]
mod real {
    use std::net::Ipv4Addr;
    use std::sync::Arc;
    use std::time::Duration;

    use serde_json::{json, Value};
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    use super::*;
    use crate::connectors::egress::{EndpointRule, NetworkClass, SystemResolver};
    use crate::connectors::local::proxy::{EgressProxy, OnBlocked, ProxyLease, RulesFn};
    use crate::connectors::local::runtimes::{RuntimeKind, RuntimeState, Runtimes};

    const WAIT: Duration = Duration::from_secs(15);

    /// A folder tree for one child and the Node to run it with.
    struct Rig {
        _dir: tempfile::TempDir,
        root: PathBuf,
        node: PathBuf,
        node_root: PathBuf,
    }

    impl Rig {
        /// `None`, with the reason printed, when there is no Node to use.
        async fn new() -> Option<Self> {
            let dir = tempfile::tempdir().unwrap();
            let root = zwiim_platform::paths::resolve(dir.path()).unwrap();
            let runtimes = Runtimes::new(root.join("runtimes"), std::env::var_os("PATH"));
            let RuntimeState::Ready(node) = runtimes.state(RuntimeKind::Node).await else {
                eprintln!("skipped: no Node at the minimum version on PATH");
                return None;
            };
            for folder in ["home", "tmp"] {
                std::fs::create_dir(root.join(folder)).unwrap();
            }
            Some(Self {
                _dir: dir,
                root,
                node: node.bin,
                node_root: node.root,
            })
        }

        fn home(&self) -> PathBuf {
            self.root.join("home")
        }

        fn fixture() -> PathBuf {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/stdio-mcp")
        }

        /// A spec with the home and tmp folders, the runtime and the fixture,
        /// and the proxy at `proxy_port`.
        fn spec(&self, proxy_port: u16, proxy_url: &str) -> LaunchSpec {
            let env = child_env(
                &self.home(),
                &self.root.join("tmp"),
                &[self.node.parent().unwrap().to_path_buf()],
                proxy_url,
                &[],
            );
            LaunchSpec {
                program: self.node.clone(),
                args: vec![Self::fixture().join("server.mjs").display().to_string()],
                cwd: self.home(),
                read: vec![self.node_root.clone(), Self::fixture()],
                read_write: vec![self.home(), self.root.join("tmp")],
                read_only_folders: Vec::new(),
                proxy_port: Some(proxy_port),
                env,
                allow_subprocesses: false,
            }
        }

        /// A spec that never reaches the network: the proxy port is one
        /// nothing listens on.
        fn quiet(&self) -> LaunchSpec {
            self.spec(9, "http://127.0.0.1:9")
        }
    }

    /// A JSON-lines MCP client on a child's stdio.
    struct Client {
        child: Child,
        stdin: tokio::process::ChildStdin,
        stdout: BufReader<tokio::process::ChildStdout>,
        next: u64,
    }

    impl Client {
        async fn start(spec: &LaunchSpec) -> Self {
            Self::over(launch(spec).expect("launch")).await
        }

        async fn over(mut child: Child) -> Self {
            let (stdout, stdin) = child.stdio();
            let mut client = Self {
                child,
                stdin,
                stdout: BufReader::new(stdout),
                next: 1,
            };
            client.request("initialize", json!({})).await;
            client
        }

        async fn request(&mut self, method: &str, params: Value) -> Value {
            let id = self.next;
            self.next += 1;
            let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
            self.stdin
                .write_all(format!("{line}\n").as_bytes())
                .await
                .unwrap();
            let mut reply = String::new();
            let read = tokio::time::timeout(WAIT, self.stdout.read_line(&mut reply))
                .await
                .expect("the child answers in time")
                .unwrap();
            assert!(
                read > 0,
                "the child closed its stdout; stderr: {}",
                self.child.stderr_tail()
            );
            let reply: Value = serde_json::from_str(&reply).unwrap();
            assert_eq!(reply["id"], id);
            reply["result"].clone()
        }

        /// Calls a fixture tool; `(is_error, text)`.
        async fn call(&mut self, tool: &str, arguments: Value) -> (bool, String) {
            let result = self
                .request("tools/call", json!({"name": tool, "arguments": arguments}))
                .await;
            (
                result["isError"].as_bool().unwrap(),
                result["content"][0]["text"].as_str().unwrap().to_string(),
            )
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

    #[tokio::test]
    async fn echo_round_trip() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&rig.quiet()).await;
        assert_eq!(
            client.call("echo", json!({"text": "hello"})).await,
            (false, "hello".to_string())
        );
        client.child.kill().await;
    }

    #[tokio::test]
    async fn env_has_nothing_inherited() {
        let Some(rig) = Rig::new().await else { return };
        std::env::set_var("ZWIIM_TEST_SECRET", "must-not-reach-the-child");
        let mut client = Client::start(&rig.quiet()).await;
        let (_, names) = client.call("env", json!({})).await;
        assert!(!names.contains("ZWIIM_TEST_SECRET"), "{names}");
        let expected: Vec<String> = rig.quiet().env.iter().map(|(n, _)| n.clone()).collect();
        for name in names.lines() {
            assert!(
                expected.iter().any(|e| e == name) || name == "__CF_USER_TEXT_ENCODING",
                "unexpected variable {name}"
            );
        }
        assert!(names.lines().any(|n| n == "HTTPS_PROXY"));
        std::env::remove_var("ZWIIM_TEST_SECRET");
        client.child.kill().await;
    }

    #[tokio::test]
    async fn child_cannot_read_home() {
        let Some(rig) = Rig::new().await else { return };
        // A file in a folder the spec doesn't name, and the user's real shell
        // profile if there is one.
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret.txt");
        std::fs::write(&secret, "top secret").unwrap();
        let mut client = Client::start(&rig.quiet()).await;
        let (is_error, text) = client
            .call("read_file", json!({"path": secret.display().to_string()}))
            .await;
        assert!(is_error, "{text}");
        assert!(!text.contains("top secret"));
        if let Some(home) = std::env::var_os("HOME") {
            let profile = Path::new(&home).join(".zshrc");
            if profile.exists() {
                let (is_error, _) = client
                    .call("read_file", json!({"path": profile.display().to_string()}))
                    .await;
                assert!(is_error);
            }
        }
        client.child.kill().await;
    }

    #[tokio::test]
    async fn child_cannot_stat_outside_allowed() {
        let Some(rig) = Rig::new().await else { return };
        // A file in a folder beside the child's own, one in another temp
        // folder, and the places a thief looks first.
        let beside = rig.root.join("beside");
        std::fs::create_dir(&beside).unwrap();
        std::fs::write(beside.join("file.txt"), "x").unwrap();
        let outside = tempfile::tempdir().unwrap();
        let elsewhere = zwiim_platform::paths::resolve(outside.path()).unwrap();
        std::fs::write(elsewhere.join("secret.txt"), "x").unwrap();
        let mut refused = vec![
            beside.join("file.txt"),
            beside,
            elsewhere.join("secret.txt"),
        ];
        if let Some(home) = std::env::var_os("HOME") {
            let home = Path::new(&home);
            // The home folder itself may be above the fixture, so a lookup
            // passes through it; what is in it is not.
            refused.extend([home.join(".ssh"), home.join("Library/Keychains")]);
        }
        let mut client = Client::start(&rig.quiet()).await;
        for path in refused {
            let (is_error, text) = client
                .call("stat", json!({"path": path.display().to_string()}))
                .await;
            assert!(is_error && text.contains("EPERM"), "{path:?}: {text}");
        }
        // Its own folder, the folders above it that a lookup passes through,
        // and a name that isn't there, which is told apart from a refusal.
        std::fs::write(rig.home().join("own.txt"), "abc").unwrap();
        for (path, shows) in [
            (rig.home().join("own.txt"), "file 3"),
            (rig.home(), "dir"),
            (rig.root.clone(), "dir"),
            (PathBuf::from("/"), "dir"),
        ] {
            let (is_error, text) = client
                .call("stat", json!({"path": path.display().to_string()}))
                .await;
            assert!(!is_error && text.starts_with(shows), "{path:?}: {text}");
        }
        let (is_error, text) = client
            .call(
                "stat",
                json!({"path": rig.home().join("missing").display().to_string()}),
            )
            .await;
        assert!(is_error && text.contains("ENOENT"), "{text}");
        client.child.kill().await;
    }

    #[tokio::test]
    async fn child_inherits_no_descriptor_even_above_the_soft_limit() {
        // The limit on open files is the whole process's, so lowering it here
        // would starve every test running beside this one. It runs alone, in
        // a copy of this test program.
        const ALONE: &str = "ZWIIM_TEST_LOWERS_NOFILE";
        if std::env::var_os(ALONE).is_none() {
            let name = module_path!().split_once("::").unwrap().1;
            let out = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "--test-threads", "1", "--nocapture"])
                .arg(format!(
                    "{name}::child_inherits_no_descriptor_even_above_the_soft_limit"
                ))
                .env(ALONE, "1")
                .output()
                .unwrap();
            let text = String::from_utf8_lossy(&out.stdout).into_owned()
                + &String::from_utf8_lossy(&out.stderr);
            assert!(out.status.success() && text.contains("1 passed"), "{text}");
            return;
        }
        let Some(rig) = Rig::new().await else { return };
        // A descriptor opened without close-on-exec, then the limit on open
        // files lowered under it, which a sweep up to the limit would miss.
        // SAFETY: plain system calls on integers and a valid struct.
        let (leaked, before) = unsafe {
            let leaked = libc::fcntl(0, libc::F_DUPFD, 700);
            assert!(leaked >= 700, "no descriptor was made");
            let mut before: libc::rlimit = std::mem::zeroed();
            libc::getrlimit(libc::RLIMIT_NOFILE, &mut before);
            let lowered = libc::rlimit {
                rlim_cur: 512,
                rlim_max: before.rlim_max,
            };
            libc::setrlimit(libc::RLIMIT_NOFILE, &lowered);
            (leaked, before)
        };
        let launched = launch(&rig.quiet());
        // SAFETY: as above.
        unsafe {
            libc::setrlimit(libc::RLIMIT_NOFILE, &before);
        }
        let mut client = Client::over(launched.expect("launch")).await;
        let (is_error, text) = client.call("fd_open", json!({ "fd": leaked })).await;
        assert!(is_error && text.contains("EBADF"), "{text}");
        // The three it is meant to have are there.
        let (is_error, text) = client.call("fd_open", json!({ "fd": 1 })).await;
        assert!(!is_error, "{text}");
        client.child.kill().await;
        // SAFETY: closes the descriptor made above.
        unsafe {
            libc::close(leaked);
        }
    }

    #[tokio::test]
    async fn child_can_read_approved_folder() {
        let Some(rig) = Rig::new().await else { return };
        // The name holds a quote and a backslash, which the profile escapes.
        let notes = rig.root.join("no\"tes\\dir");
        std::fs::create_dir(&notes).unwrap();
        std::fs::write(notes.join("a.txt"), "approved").unwrap();
        let mut spec = rig.quiet();
        spec.read_only_folders.push(notes.clone());
        let mut client = Client::start(&spec).await;
        let (is_error, text) = client
            .call(
                "read_file",
                json!({"path": notes.join("a.txt").display().to_string()}),
            )
            .await;
        assert_eq!((is_error, text.as_str()), (false, "approved"));
        client.child.kill().await;
    }

    #[tokio::test]
    async fn child_cannot_write_read_only_folder() {
        let Some(rig) = Rig::new().await else { return };
        let notes = rig.root.join("notes");
        std::fs::create_dir(&notes).unwrap();
        let mut spec = rig.quiet();
        spec.read_only_folders.push(notes.clone());
        let mut client = Client::start(&spec).await;
        let target = notes.join("new.txt");
        let (is_error, text) = client
            .call(
                "write_file",
                json!({"path": target.display().to_string(), "text": "x"}),
            )
            .await;
        assert!(is_error, "{text}");
        assert!(!target.exists());
        // Its own home is writable.
        let own = rig.home().join("own.txt");
        let (is_error, text) = client
            .call(
                "write_file",
                json!({"path": own.display().to_string(), "text": "x"}),
            )
            .await;
        assert!(!is_error, "{text}");
        assert!(own.exists());
        client.child.kill().await;
    }

    #[tokio::test]
    async fn raw_connect_fails() {
        let Some(rig) = Rig::new().await else { return };
        // A listener on a port that isn't the proxy's.
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut client = Client::start(&rig.quiet()).await;
        let (is_error, text) = client
            .call("raw_connect", json!({"host": "127.0.0.1", "port": port}))
            .await;
        assert!(is_error, "reached the listener: {text}");
        // The Host's own port probe may connect too; only the fixture's
        // marker would mean the child got through.
        while let Ok(Ok((mut stream, _))) =
            tokio::time::timeout(Duration::from_millis(300), listener.accept()).await
        {
            let mut seen = Vec::new();
            let _ = tokio::time::timeout(Duration::from_millis(300), stream.read_to_end(&mut seen))
                .await;
            assert!(
                !String::from_utf8_lossy(&seen).contains("raw-connect-marker"),
                "the child reached the listener"
            );
        }
        client.child.kill().await;
    }

    /// Answers every request with `200 hi` and counts the `GET /hello`s, the
    /// one the fixture is asked to fetch. A browser on this machine (the Host's
    /// own, or the user's) may probe a listening port with `GET /` or `HEAD /`.
    async fn origin() -> (u16, Arc<std::sync::atomic::AtomicUsize>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let count = count.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    if buf[..n].starts_with(b"GET /hello ") {
                        count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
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

    async fn proxy_with(rules: Vec<EndpointRule>) -> (Arc<EgressProxy>, ProxyLease, Blocked) {
        let blocked = Blocked::default();
        let seen = blocked.clone();
        let on_blocked: OnBlocked = Arc::new(move |_, origin| {
            seen.lock().unwrap().push(origin.to_string());
        });
        let proxy = EgressProxy::start(Arc::new(SystemResolver), on_blocked)
            .await
            .unwrap();
        let rules: RulesFn = Arc::new(move || rules.clone());
        let lease = proxy.lease("stdio-test", rules);
        (proxy, lease, blocked)
    }

    type Blocked = Arc<std::sync::Mutex<Vec<String>>>;

    #[tokio::test]
    async fn fetch_through_proxy_reaches_allowed_origin() {
        let Some(rig) = Rig::new().await else { return };
        let (allowed, hits) = origin().await;
        let (other, other_hits) = origin().await;
        // Node tunnels even plain-http fetches through `CONNECT`, which a
        // `local` rule for the `http` origin matches.
        let rule = EndpointRule::new(
            &format!("http://127.0.0.1:{allowed}"),
            false,
            NetworkClass::Local,
        )
        .unwrap();
        let (proxy, lease, blocked) = proxy_with(vec![rule]).await;
        let mut client = Client::start(&rig.spec(proxy.port(), &lease.proxy_url())).await;

        let url = format!("http://127.0.0.1:{allowed}/hello");
        let (is_error, text) = client.call("fetch", json!({"url": url})).await;
        assert_eq!((is_error, text.as_str()), (false, "200 hi"));
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1);

        // An origin no rule names is refused by the proxy and reported.
        let url = format!("http://127.0.0.1:{other}/hello");
        let (_, text) = client.call("fetch", json!({"url": url})).await;
        assert!(!text.starts_with("200"), "{text}");
        assert_eq!(other_hits.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert!(blocked
            .lock()
            .unwrap()
            .iter()
            .any(|origin| origin.contains(&other.to_string())));
        client.child.kill().await;
    }

    /// A spec for a child that may start processes, which a server may not.
    fn forking(rig: &Rig) -> LaunchSpec {
        LaunchSpec {
            allow_subprocesses: true,
            ..rig.quiet()
        }
    }

    /// Both pids a `spawn_child` call reports: the server's and the new one's.
    fn two_pids(text: &str) -> Vec<i32> {
        text.split(' ').map(|p| p.parse().unwrap()).collect()
    }

    #[tokio::test]
    async fn kill_takes_the_group() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&forking(&rig)).await;
        let (_, pids) = client.call("spawn_child", json!({})).await;
        let pids = two_pids(&pids);
        assert!(pids.iter().all(|pid| alive(*pid)));
        client.child.kill().await;
        for pid in pids {
            assert!(gone(pid).await, "process {pid} survived the kill");
        }
    }

    #[tokio::test]
    async fn dropping_the_child_takes_the_group() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&forking(&rig)).await;
        let (_, pids) = client.call("spawn_child", json!({})).await;
        let pids = two_pids(&pids);
        drop(client);
        for pid in pids {
            assert!(gone(pid).await, "process {pid} survived the drop");
        }
    }

    #[tokio::test]
    async fn rss_covers_the_group() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&forking(&rig)).await;
        let alone = client.child.rss_bytes().unwrap();
        assert!(alone > 1_000_000, "{alone}");
        client.call("spawn_child", json!({})).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(client.child.rss_bytes().unwrap() > alone);
        client.child.kill().await;
    }

    #[tokio::test]
    async fn detached_grandchild_cannot_be_spawned_at_run_time() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&rig.quiet()).await;
        // A process in a session of its own would outlive the group kill.
        for detached in [true, false] {
            let (is_error, text) = client
                .call("spawn_child", json!({ "detached": detached }))
                .await;
            assert!(is_error, "detached {detached} started: {text}");
        }
        // The server itself is fine.
        assert_eq!(
            client.call("echo", json!({"text": "ok"})).await,
            (false, "ok".to_string())
        );
        client.child.kill().await;
    }

    #[tokio::test]
    async fn install_launch_may_fork() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&forking(&rig)).await;
        let (is_error, text) = client.call("spawn_child", json!({})).await;
        assert!(!is_error, "{text}");
        assert!(two_pids(&text).iter().all(|pid| alive(*pid)));
        client.child.kill().await;
    }

    #[tokio::test]
    async fn kill_takes_recorded_descendants() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&forking(&rig)).await;
        // In a session of its own, so the group kill doesn't reach it.
        let (_, pids) = client
            .call("spawn_child", json!({ "detached": true }))
            .await;
        let pids = two_pids(&pids);
        // The watchdog's look at the child records it.
        client.child.rss_bytes().unwrap();
        client.child.kill().await;
        for pid in pids {
            assert!(gone(pid).await, "process {pid} survived the kill");
        }
    }

    #[tokio::test]
    async fn a_descendant_is_found_when_the_kill_is_the_first_look() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&forking(&rig)).await;
        let (_, pids) = client
            .call("spawn_child", json!({ "detached": true }))
            .await;
        let pids = two_pids(&pids);
        drop(client);
        for pid in pids {
            assert!(gone(pid).await, "process {pid} survived the drop");
        }
    }

    #[tokio::test]
    async fn rss_counts_a_descendant_outside_the_group() {
        let Some(rig) = Rig::new().await else { return };
        let mut client = Client::start(&forking(&rig)).await;
        let alone = client.child.rss_bytes().unwrap();
        client
            .call("spawn_child", json!({ "detached": true }))
            .await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(client.child.rss_bytes().unwrap() > alone);
        client.child.kill().await;
    }

    #[tokio::test]
    async fn stderr_keeps_only_the_end() {
        let Some(rig) = Rig::new().await else { return };
        let mut spec = rig.quiet();
        spec.args = vec![
            "-e".into(),
            "console.error('x'.repeat(30000) + 'THE-END')".into(),
        ];
        let mut child = launch(&spec).unwrap();
        let status = tokio::time::timeout(WAIT, child.wait())
            .await
            .unwrap()
            .unwrap();
        assert!(status.success());
        // The drain may still be reading the last chunk.
        tokio::time::sleep(Duration::from_millis(200)).await;
        let tail = child.stderr_tail();
        assert_eq!(tail.len(), STDERR_KEEP);
        assert!(tail.ends_with("THE-END\n"), "{}", &tail[tail.len() - 20..]);
    }

    #[tokio::test]
    async fn a_program_outside_the_allowed_roots_does_not_run() {
        let Some(rig) = Rig::new().await else { return };
        let mut spec = rig.quiet();
        // Node is allowed to run but not to start /bin/sh.
        spec.args = vec![
            "-e".into(),
            "try { require('child_process').execFileSync('/bin/sh', ['-c', 'echo ran']); \
             console.log('RAN') } catch { console.log('REFUSED') }"
                .into(),
        ];
        let mut child = launch(&spec).unwrap();
        let (mut stdout, _stdin) = child.stdio();
        let mut out = String::new();
        tokio::time::timeout(WAIT, stdout.read_to_string(&mut out))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(out.trim(), "REFUSED");
    }

    #[test]
    fn linked_libraries_found_from_the_headers() {
        let Some(node) = std::env::var_os("PATH").and_then(|path| {
            std::env::split_paths(&path)
                .map(|dir| dir.join("node"))
                .find(|path| path.exists())
        }) else {
            eprintln!("skipped: no node on PATH");
            return;
        };
        let node = zwiim_platform::paths::resolve(node).unwrap();
        let libraries = linked_libraries(&node);
        // Whatever it lists exists, and none is a system library.
        for library in &libraries {
            assert!(library.exists(), "{library:?}");
            assert!(!library.starts_with("/usr/lib") && !library.starts_with("/System"));
        }
        // A Mach-O of the system's own has nothing outside the system folders.
        assert!(linked_libraries(Path::new("/bin/ls")).is_empty());
        assert!(linked_libraries(Path::new("/etc/hosts")).is_empty());
    }
}
