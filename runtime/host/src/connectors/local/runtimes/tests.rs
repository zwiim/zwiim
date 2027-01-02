//! Finding runtimes with fake `node` scripts on a temp `PATH`, and installing
//! private ones from a local HTTP server that can honour or ignore `Range`,
//! change its `ETag` and drop the connection part way. Nothing here touches
//! the internet.

use std::collections::VecDeque;
use std::io::Write as _;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;
use crate::connectors::egress::SystemResolver;

// -- finding the user's runtime ---------------------------------------------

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
    let path = std::env::join_paths([bin]).unwrap();
    (dir, path)
}

fn runtimes_on(path: OsString) -> (tempfile::TempDir, Runtimes) {
    let root = tempfile::tempdir().unwrap();
    let runtimes = Runtimes::new(root.path().join("runtimes"), Some(path));
    (root, runtimes)
}

#[tokio::test]
async fn user_node_new_enough_is_used() {
    let (dir, path) = path_with("node", "v24.6.0");
    let (_root, runtimes) = runtimes_on(path);
    let RuntimeState::Ready(found) = runtimes.state(RuntimeKind::Node).await else {
        panic!("not ready");
    };
    assert_eq!(found.version, Version::new(24, 6, 0));
    assert!(!found.private);
    let real = zwiim_platform::paths::resolve(dir.path()).unwrap();
    assert_eq!(found.bin, real.join("bin").join("node"));
    // The sandbox is given the binary, not the prefix it sits in, which for
    // `/usr/local/bin/node` would be all of `/usr/local`.
    assert_eq!(found.root, found.bin);
}

#[tokio::test]
async fn a_node_in_a_shared_prefix_gets_only_its_own_file() {
    let (dir, path) = path_with("node", "v24.6.0");
    // What else a prefix like `/usr/local` holds.
    let prefix = dir.path();
    for other in [
        "lib/node_modules/npm",
        "share/doc",
        "include/node",
        "bin/tool",
    ] {
        let at = prefix.join(other);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(&at, "x").ok();
    }
    let (_root, runtimes) = runtimes_on(path);
    let RuntimeState::Ready(found) = runtimes.state(RuntimeKind::Node).await else {
        panic!("not ready");
    };
    assert!(found.root.is_file());
    assert!(!found
        .root
        .starts_with(zwiim_platform::paths::resolve(&prefix).unwrap().join("lib")));
    assert_eq!(
        found.root,
        zwiim_platform::paths::resolve(&prefix)
            .unwrap()
            .join("bin/node")
    );
}

#[test]
fn a_runtime_in_the_home_folder_or_the_disk_or_usr_is_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let home = zwiim_platform::paths::resolve(tmp.path())
        .unwrap()
        .join("home");
    let data = zwiim_platform::paths::resolve(tmp.path())
        .unwrap()
        .join("zwiim-data");
    for dir in [
        ".ssh",
        "Library/Keychains",
        ".gnupg",
        "bin",
        ".nvm/versions/node/v22/bin",
    ] {
        std::fs::create_dir_all(home.join(dir)).unwrap();
    }
    std::fs::create_dir_all(&data).unwrap();
    let data = [data];
    let node = |dir: &Path| dir.join("node");

    // The usual places, under the home folder or not.
    assert!(placed_safely(&node(&home.join("bin")), &home, &data));
    assert!(placed_safely(
        &node(&home.join(".nvm/versions/node/v22/bin")),
        &home,
        &data
    ));
    let elsewhere = zwiim_platform::paths::resolve(tmp.path())
        .unwrap()
        .join("opt/bin");
    std::fs::create_dir_all(&elsewhere).unwrap();
    assert!(placed_safely(&node(&elsewhere), &home, &data));
    // The home folder itself, what holds it, the disk, and `/usr`.
    assert!(!placed_safely(&node(&home), &home, &data));
    assert!(!placed_safely(&node(home.parent().unwrap()), &home, &data));
    assert!(!placed_safely(Path::new("/node"), &home, &data));
    assert!(!placed_safely(Path::new("/usr/node"), &home, &data));
    // Keys, and Zwiim's own data.
    assert!(!placed_safely(&node(&home.join(".ssh")), &home, &data));
    assert!(!placed_safely(
        &node(&home.join("Library/Keychains")),
        &home,
        &data
    ));
    assert!(!placed_safely(&node(&home.join(".gnupg")), &home, &data));
    assert!(!placed_safely(&node(&data[0]), &home, &data));
    // A relative path has no place at all.
    assert!(!placed_safely(Path::new("node"), &home, &data));
}

#[tokio::test]
async fn user_node_too_old_is_missing_with_found() {
    let (_dir, path) = path_with("node", "v20.11.0");
    let (_root, runtimes) = runtimes_on(path);
    assert_eq!(
        runtimes.state(RuntimeKind::Node).await,
        RuntimeState::Missing {
            need: "Node 22.21 or later".into(),
            found: Some("20.11.0".into()),
        }
    );
}

#[test]
fn search_path_adds_the_usual_places_after_path_and_only_the_newest_nvm_node() {
    let home = tempfile::tempdir().unwrap();
    for version in ["v18.20.0", "v22.9.0", "v22.21.1", "not-a-version"] {
        std::fs::create_dir_all(home.path().join(".nvm/versions/node").join(version)).unwrap();
    }
    let joined = search_path(Some("/first:/second".into()), Some(home.path()));
    let dirs: Vec<PathBuf> = std::env::split_paths(&joined).collect();
    let at = |dir: &str| dirs.iter().position(|d| d == Path::new(dir)).unwrap();
    assert_eq!(
        &dirs[..2],
        [PathBuf::from("/first"), PathBuf::from("/second")]
    );
    assert!(at("/second") < at("/opt/homebrew/bin"));
    assert!(at("/opt/homebrew/bin") < at("/usr/local/bin"));
    for under_home in [".local/bin", ".cargo/bin", ".volta/bin"] {
        assert!(dirs.contains(&home.path().join(under_home)), "{under_home}");
    }
    let nvm: Vec<_> = dirs
        .iter()
        .filter(|d| d.starts_with(home.path().join(".nvm")))
        .collect();
    assert_eq!(nvm, [&home.path().join(".nvm/versions/node/v22.21.1/bin")]);
}

#[tokio::test]
async fn nothing_on_path_is_missing_without_found() {
    let (_root, runtimes) = runtimes_on(OsString::new());
    assert_eq!(
        runtimes.state(RuntimeKind::Uv).await,
        RuntimeState::Missing {
            need: "uv 0.5 or later".into(),
            found: None,
        }
    );
}

#[tokio::test]
async fn user_uv_is_found_by_its_version_line() {
    let (dir, path) = path_with("uv", "uv 0.9.5 (Homebrew 2025-10-07)");
    let (_root, runtimes) = runtimes_on(path);
    let RuntimeState::Ready(found) = runtimes.state(RuntimeKind::Uv).await else {
        panic!("not ready");
    };
    assert_eq!(found.version, Version::new(0, 9, 5));
    // A uv is one file; that is all the sandbox may execute.
    let real = zwiim_platform::paths::resolve(dir.path()).unwrap();
    assert_eq!(found.root, real.join("bin").join("uv"));
}

#[test]
fn node_22_20_is_too_old_22_21_ok_24_4_too_old_24_5_ok() {
    let node = |v: &str| RuntimeKind::Node.accepts(&Version::parse(v).unwrap());
    assert!(!node("22.20.0"));
    assert!(node("22.21.0"));
    assert!(node("22.22.3"));
    assert!(!node("24.4.1"));
    assert!(node("24.5.0"));
    assert!(node("26.0.0"));
    assert!(node("25.0.0"));
    // Lines between the two that carry the flag, and older ones, don't.
    assert!(!node("23.9.0"));
    assert!(!node("20.11.0"));
}

#[test]
fn version_lines_parse() {
    let node = |s| parse_version(RuntimeKind::Node, s);
    let uv = |s| parse_version(RuntimeKind::Uv, s);
    assert_eq!(node("v24.6.0\n"), Some(Version::new(24, 6, 0)));
    assert_eq!(node("24.6.0"), None);
    assert_eq!(uv("uv 0.9.5\n"), Some(Version::new(0, 9, 5)));
    assert_eq!(uv("v0.9.5"), None);
}

// -- the pins -----------------------------------------------------------------

#[test]
fn runtimes_json_parses_for_both_arches() {
    let pins: Pins = serde_json::from_str(PINS).unwrap();
    assert!(RuntimeKind::Node.accepts(&pins.node.version));
    assert!(RuntimeKind::Uv.accepts(&pins.uv.version));
    let rules = download_rules();
    for (kind, pin) in [(RuntimeKind::Node, &pins.node), (RuntimeKind::Uv, &pins.uv)] {
        for platform in ["darwin-arm64", "darwin-x64"] {
            let download = pin
                .downloads
                .get(platform)
                .unwrap_or_else(|| panic!("{} has no {platform}", kind.name()));
            assert_eq!(download.sha256.len(), 64, "{}", download.url);
            assert!(download.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
            assert!(download.url.contains(&pin.version.to_string()));
            // Where the pin points is where the download may go.
            let url = Url::parse(&download.url).unwrap();
            assert!(rules.iter().any(|rule| rule.matches(&url)), "{url}");
        }
    }
}

// -- unpacking ----------------------------------------------------------------

/// A tar.gz built by hand, so entries the `tar` builder refuses can be made.
struct Tar(tar::Builder<flate2::write::GzEncoder<Vec<u8>>>);

impl Tar {
    fn new() -> Self {
        Self(tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::fast(),
        )))
    }

    /// An entry whose name goes in as given, `..` and all.
    fn raw(&mut self, name: &str, kind: tar::EntryType, link: Option<&str>, data: &[u8]) {
        let mut header = tar::Header::new_gnu();
        header.as_old_mut().name[..name.len()].copy_from_slice(name.as_bytes());
        header.set_entry_type(kind);
        header.set_mode(0o755);
        header.set_size(data.len() as u64);
        if let Some(link) = link {
            header.set_link_name(link).unwrap();
        }
        header.set_cksum();
        self.0.append(&header, data).unwrap();
    }

    fn file(&mut self, name: &str, data: &[u8]) {
        self.raw(name, tar::EntryType::Regular, None, data);
    }

    fn finish(self) -> Vec<u8> {
        self.0.into_inner().unwrap().finish().unwrap()
    }
}

/// A runtime archive with its `bin/node`, plus `filler` bytes that don't
/// compress, so a download has a size worth interrupting.
fn node_archive(filler: usize) -> Vec<u8> {
    let mut tar = Tar::new();
    tar.file("node-v1/bin/node", b"#!/bin/sh\necho v26.1.0\n");
    // A link the real archives have, pointing up and across.
    tar.raw(
        "node-v1/bin/npm",
        tar::EntryType::Symlink,
        Some("../lib/npm.js"),
        b"",
    );
    tar.file("node-v1/lib/npm.js", b"npm");
    let mut state = 0x2545_f491_4f6c_dd1d_u64;
    let noise: Vec<u8> = (0..filler)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state as u8
        })
        .collect();
    tar.file("node-v1/filler.bin", &noise);
    tar.finish()
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn unpack(archive: Vec<u8>) -> (tempfile::TempDir, Result<(), RuntimeError>) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.tar.gz");
    std::fs::File::create(&file)
        .unwrap()
        .write_all(&archive)
        .unwrap();
    let result = unpack_archive(
        &file,
        &dir.path().join(".unpack-x"),
        &dir.path().join("node-1"),
        RuntimeKind::Node,
    );
    (dir, result)
}

#[test]
fn a_good_archive_unpacks_to_its_top_folder() {
    let (dir, result) = unpack(node_archive(1000));
    result.unwrap();
    assert!(dir.path().join("node-1/bin/node").is_file());
    assert!(dir.path().join("node-1/bin/npm").is_symlink());
    assert!(!dir.path().join(".unpack-x").exists());
}

#[test]
fn tar_with_dotdot_entry_is_refused() {
    let mut tar = Tar::new();
    tar.file("node-v1/bin/node", b"x");
    tar.file("node-v1/../../escaped.txt", b"x");
    let (dir, result) = unpack(tar.finish());
    assert!(
        matches!(result, Err(RuntimeError::Archive(_))),
        "{result:?}"
    );
    assert!(!dir.path().join("escaped.txt").exists());
    assert!(!dir.path().join("node-1").exists());
}

#[test]
fn tar_with_absolute_entry_is_refused() {
    let target = tempfile::tempdir().unwrap();
    let absolute = target.path().join("abs.txt");
    let mut tar = Tar::new();
    tar.file(absolute.to_str().unwrap(), b"x");
    let (_dir, result) = unpack(tar.finish());
    assert!(
        matches!(result, Err(RuntimeError::Archive(_))),
        "{result:?}"
    );
    assert!(!absolute.exists());
}

#[test]
fn tar_with_a_link_leaving_the_folder_is_refused() {
    for target in ["/etc/passwd", "../../outside", "../.."] {
        let mut tar = Tar::new();
        tar.file("node-v1/bin/node", b"x");
        tar.raw("node-v1/bin/l", tar::EntryType::Symlink, Some(target), b"");
        let (_dir, result) = unpack(tar.finish());
        assert!(
            matches!(result, Err(RuntimeError::Archive(_))),
            "{target}: {result:?}"
        );
    }
}

#[test]
fn tar_cannot_write_through_a_link() {
    // `d/x` points back at the root, which a plain check of `..` would let
    // `d/x/l` use to point out of it.
    let mut tar = Tar::new();
    tar.file("node-v1/bin/node", b"x");
    tar.raw("node-v1/d/x", tar::EntryType::Symlink, Some(".."), b"");
    tar.raw(
        "node-v1/d/x/l",
        tar::EntryType::Symlink,
        Some("../../.."),
        b"",
    );
    let (_dir, result) = unpack(tar.finish());
    assert!(
        matches!(result, Err(RuntimeError::Archive(_))),
        "{result:?}"
    );
}

#[test]
fn tar_without_the_executable_is_refused() {
    let mut tar = Tar::new();
    tar.file("node-v1/README", b"x");
    let (dir, result) = unpack(tar.finish());
    assert!(
        matches!(result, Err(RuntimeError::Archive(_))),
        "{result:?}"
    );
    assert!(!dir.path().join("node-1").exists());
}

#[test]
fn leftover_unpack_is_cleaned_on_start() {
    let root = tempfile::tempdir().unwrap();
    let leftover = root.path().join(".unpack-abc");
    std::fs::create_dir_all(leftover.join("node-v1")).unwrap();
    let keep = root.path().join("node-26.0.0");
    std::fs::create_dir(&keep).unwrap();
    let _ = Runtimes::new(root.path().to_path_buf(), None);
    assert!(!leftover.exists());
    assert!(keep.exists());
}

// -- the download server --------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
struct Seen {
    range: Option<String>,
    if_range: Option<String>,
}

struct Server {
    body: Mutex<Vec<u8>>,
    etag: Mutex<String>,
    honor_range: AtomicBool,
    /// Per request, how many bytes of its body to send before the connection
    /// drops; none left means the request completes.
    drops: Mutex<VecDeque<usize>>,
    seen: Mutex<Vec<Seen>>,
}

struct Fixture {
    addr: SocketAddr,
    server: Arc<Server>,
}

impl Fixture {
    async fn start(body: Vec<u8>) -> Self {
        let server = Arc::new(Server {
            body: Mutex::new(body),
            etag: Mutex::new("\"v1\"".into()),
            honor_range: AtomicBool::new(true),
            drops: Mutex::default(),
            seen: Mutex::default(),
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let shared = server.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                tokio::spawn(answer(stream, shared.clone()));
            }
        });
        Self { addr, server }
    }

    fn url(&self) -> String {
        format!("http://{}/node.tar.gz", self.addr)
    }

    fn client(&self) -> Arc<EgressHttpClient> {
        let rule = EndpointRule::new(&format!("http://{}", self.addr), false, NetworkClass::Local)
            .unwrap();
        let guard = EgressGuard::new(vec![rule], Arc::new(SystemResolver));
        Arc::new(EgressHttpClient::new(Arc::new(guard)).unwrap())
    }

    /// The next requests drop after these many bytes of their bodies. A
    /// request whose body is shorter than that completes.
    fn drop_after(&self, bytes: &[usize]) {
        self.server.drops.lock().unwrap().extend(bytes.iter());
    }

    fn seen(&self) -> Vec<Seen> {
        self.server.seen.lock().unwrap().clone()
    }

    /// Runtimes for the test platform, pinned to this server's file.
    fn runtimes(&self, root: &Path, sha256: &str) -> Runtimes {
        self.runtimes_at(root, "26.1.0", sha256)
    }

    fn runtimes_at(&self, root: &Path, version: &str, sha256: &str) -> Runtimes {
        let pin = |kind: &str| {
            format!(
                r#""{kind}": {{"version": "{version}", "test": {{"url": "{}", "sha256": "{sha256}"}}}}"#,
                self.url()
            )
        };
        let pins = serde_json::from_str(&format!("{{{}, {}}}", pin("node"), pin("uv"))).unwrap();
        let mut runtimes = Runtimes::with_pins(root.to_path_buf(), None, pins, "test");
        runtimes.retry_delays = [Duration::ZERO; 3];
        runtimes
    }
}

async fn answer(mut stream: tokio::net::TcpStream, server: Arc<Server>) {
    let mut request = Vec::new();
    let mut buf = [0u8; 1024];
    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut buf).await {
            Ok(0) | Err(_) => return,
            Ok(n) => request.extend_from_slice(&buf[..n]),
        }
    }
    let text = String::from_utf8_lossy(&request).to_ascii_lowercase();
    let header = |name: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(&format!("{name}: ")))
            .map(str::to_string)
    };
    let seen = Seen {
        range: header("range"),
        // Case matters for an ETag, so read it from the original text.
        if_range: String::from_utf8_lossy(&request)
            .lines()
            .filter_map(|line| line.split_once(": "))
            .find(|(name, _)| name.eq_ignore_ascii_case("if-range"))
            .map(|(_, value)| value.to_string()),
    };
    server.seen.lock().unwrap().push(seen.clone());

    let body = server.body.lock().unwrap().clone();
    let etag = server.etag.lock().unwrap().clone();
    let start = seen
        .range
        .as_deref()
        .and_then(|r| r.strip_prefix("bytes="))
        .and_then(|r| r.strip_suffix('-'))
        .and_then(|r| r.parse::<usize>().ok())
        .filter(|_| server.honor_range.load(Ordering::SeqCst))
        .filter(|_| seen.if_range.as_deref().is_none_or(|v| v == etag));
    let (head, slice) = match start {
        Some(start) if start >= body.len() => {
            let head = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(head.as_bytes()).await;
            return;
        }
        Some(start) => (
            format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{}/{}\r\nContent-Length: {}\r\nETag: {etag}\r\nConnection: close\r\n\r\n",
                body.len() - 1,
                body.len(),
                body.len() - start
            ),
            &body[start..],
        ),
        None => (
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nETag: {etag}\r\nConnection: close\r\n\r\n",
                body.len()
            ),
            &body[..],
        ),
    };
    let _ = stream.write_all(head.as_bytes()).await;
    let cut = server.drops.lock().unwrap().pop_front();
    match cut {
        Some(cut) if cut < slice.len() => {
            let _ = stream.write_all(&slice[..cut]).await;
            let _ = stream.flush().await;
            // Dropped without the rest.
        }
        _ => {
            let _ = stream.write_all(slice).await;
            let _ = stream.shutdown().await;
        }
    }
}

fn no_progress(_: u64, _: Option<u64>) {}

fn partial_files(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(root.join(".partial"))
        .map(|dir| {
            dir.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

// -- installing -----------------------------------------------------------------

#[tokio::test]
async fn private_install_unpacks_a_checked_download() {
    let archive = node_archive(50_000);
    let fixture = Fixture::start(archive.clone()).await;
    let root = tempfile::tempdir().unwrap();
    let runtimes = fixture.runtimes(root.path(), &sha256_hex(&archive));

    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let found = runtimes
        .install(RuntimeKind::Node, fixture.client(), move |done, total| {
            log.lock().unwrap().push((done, total));
        })
        .await
        .unwrap();

    assert!(found.private);
    assert_eq!(found.version, Version::new(26, 1, 0));
    let dir = zwiim_platform::paths::resolve(root.path())
        .unwrap()
        .join("node-26.1.0");
    assert_eq!(found.root, dir);
    assert_eq!(found.bin, dir.join("bin").join("node"));
    assert!(found.bin.is_file());
    // The download and its sidecar are gone, and progress ended at the total.
    assert!(partial_files(root.path()).is_empty());
    let last = *seen.lock().unwrap().last().unwrap();
    assert_eq!(last, (archive.len() as u64, Some(archive.len() as u64)));
    // With no node on the PATH, this is now the runtime.
    assert_eq!(
        runtimes.state(RuntimeKind::Node).await,
        RuntimeState::Ready(found)
    );
}

#[tokio::test]
async fn private_install_checks_sha256() {
    let archive = node_archive(5_000);
    let fixture = Fixture::start(archive).await;
    let root = tempfile::tempdir().unwrap();
    let runtimes = fixture.runtimes(root.path(), &"0".repeat(64));

    let err = runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap_err();
    assert!(matches!(err, RuntimeError::Checksum), "{err:?}");
    // Nothing is left: no download, no unpacked folder.
    assert!(partial_files(root.path()).is_empty());
    assert!(!root.path().join("node-26.1.0").exists());
    // One fresh download was tried before giving up.
    assert_eq!(fixture.seen().len(), 2);
    assert!(matches!(
        runtimes.state(RuntimeKind::Node).await,
        RuntimeState::Missing { .. }
    ));
}

#[tokio::test]
async fn download_resumes_with_range_after_drop() {
    let archive = node_archive(100_000);
    let total = archive.len();
    let fixture = Fixture::start(archive.clone()).await;
    fixture.drop_after(&[total * 4 / 10]);
    let root = tempfile::tempdir().unwrap();
    let runtimes = fixture.runtimes(root.path(), &sha256_hex(&archive));

    runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap();

    let seen = fixture.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].range, None);
    let from = seen[1].range.clone().unwrap();
    let offset: usize = from
        .strip_prefix("bytes=")
        .and_then(|r| r.strip_suffix('-'))
        .unwrap()
        .parse()
        .unwrap();
    // What had arrived before the drop, and not a byte more or less than a
    // prefix of the file.
    assert!(offset > 0 && offset <= total * 4 / 10, "{offset}");
    assert_eq!(seen[1].if_range.as_deref(), Some("\"v1\""));
    // The hash over the joined file was right, or it wouldn't have unpacked.
    assert!(root.path().join("node-26.1.0/bin/node").is_file());
}

#[tokio::test]
async fn resume_after_restart_uses_partial() {
    let archive = node_archive(100_000);
    let total = archive.len();
    let fixture = Fixture::start(archive.clone()).await;
    // The first Host's attempt, and all its retries, fail early.
    fixture.drop_after(&[total / 2, total / 10, total / 10, total / 10]);
    let root = tempfile::tempdir().unwrap();
    let sha = sha256_hex(&archive);
    let first = fixture.runtimes(root.path(), &sha);
    let err = first
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap_err();
    let RuntimeError::Paused { done, total: size } = err else {
        panic!("{err:?}");
    };
    assert_eq!(size, Some(total as u64));
    assert!(done > 0);
    drop(first);

    // A new Host sees the paused download before anyone asks to resume.
    let second = fixture.runtimes(root.path(), &sha);
    assert_eq!(
        second.state(RuntimeKind::Node).await,
        RuntimeState::Paused {
            done,
            total: Some(total as u64)
        }
    );
    let before = fixture.seen().len();
    second
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap();
    let seen = fixture.seen();
    assert_eq!(seen.len(), before + 1);
    assert_eq!(
        seen.last().unwrap().range,
        Some(format!("bytes={done}-")),
        "continues where the file stopped"
    );
}

#[tokio::test]
async fn server_ignoring_range_restarts_from_zero() {
    let archive = node_archive(100_000);
    let total = archive.len();
    let fixture = Fixture::start(archive.clone()).await;
    fixture.server.honor_range.store(false, Ordering::SeqCst);
    fixture.drop_after(&[total / 2]);
    let root = tempfile::tempdir().unwrap();
    let runtimes = fixture.runtimes(root.path(), &sha256_hex(&archive));

    let progress = Arc::new(Mutex::new(Vec::new()));
    let log = progress.clone();
    runtimes
        .install(RuntimeKind::Node, fixture.client(), move |done, _| {
            log.lock().unwrap().push(done);
        })
        .await
        .unwrap();

    // It asked for the rest, got the whole file, and wrote it over the old.
    let seen = fixture.seen();
    assert_eq!(seen.len(), 2);
    assert!(seen[1].range.is_some());
    assert!(root.path().join("node-26.1.0/bin/node").is_file());
    let progress = progress.lock().unwrap();
    assert!(
        progress.windows(2).any(|w| w[1] < w[0]),
        "progress went back to the start: {progress:?}"
    );
}

#[tokio::test]
async fn a_changed_etag_starts_again() {
    let first = node_archive(100_000);
    let second = node_archive(120_000);
    let fixture = Fixture::start(first.clone()).await;
    fixture.drop_after(&[first.len() / 2, 1000, 1000, 1000]);
    let root = tempfile::tempdir().unwrap();
    // The pin is for the file that is there after the change.
    let runtimes = fixture.runtimes(root.path(), &sha256_hex(&second));
    let err = runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap_err();
    assert!(matches!(err, RuntimeError::Paused { .. }), "{err:?}");

    // The file changes on the server while the download is paused.
    *fixture.server.body.lock().unwrap() = second;
    *fixture.server.etag.lock().unwrap() = "\"v2\"".into();
    runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap();

    // The resume carried the old validator, the server answered with the new
    // whole file, and that is what was checked.
    let last = fixture.seen().pop().unwrap();
    assert!(last.range.is_some());
    assert_eq!(last.if_range.as_deref(), Some("\"v1\""));
    assert!(root.path().join("node-26.1.0/bin/node").is_file());
}

#[tokio::test]
async fn three_drops_then_paused() {
    let archive = node_archive(100_000);
    let total = archive.len();
    let fixture = Fixture::start(archive.clone()).await;
    // The first try and the three retries all drop, short of the end.
    fixture.drop_after(&[total / 5; 4]);
    let root = tempfile::tempdir().unwrap();
    let runtimes = fixture.runtimes(root.path(), &sha256_hex(&archive));

    let err = runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap_err();
    let RuntimeError::Paused { done, total: size } = err else {
        panic!("{err:?}");
    };
    assert_eq!(fixture.seen().len(), 4);
    assert_eq!(size, Some(total as u64));
    assert!(done > 0 && done < total as u64);
    assert_eq!(
        runtimes.state(RuntimeKind::Node).await,
        RuntimeState::Paused {
            done,
            total: Some(total as u64)
        }
    );

    // Resume is calling install again, and it finishes.
    runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap();
    assert_eq!(fixture.seen().len(), 5);
    assert!(matches!(
        runtimes.state(RuntimeKind::Node).await,
        RuntimeState::Ready(_)
    ));
}

#[tokio::test]
async fn a_drop_before_any_byte_arrives_pauses_at_zero() {
    let archive = node_archive(10_000);
    let fixture = Fixture::start(archive.clone()).await;
    fixture.drop_after(&[0; 4]);
    let root = tempfile::tempdir().unwrap();
    let runtimes = fixture.runtimes(root.path(), &sha256_hex(&archive));
    let err = runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap_err();
    assert!(
        matches!(err, RuntimeError::Paused { done: 0, .. }),
        "{err:?}"
    );
    // Nothing to resume from, so nothing is offered.
    assert!(matches!(
        runtimes.state(RuntimeKind::Node).await,
        RuntimeState::Missing { .. }
    ));
}

#[tokio::test]
async fn partial_for_old_pin_is_deleted() {
    let archive = node_archive(100_000);
    let total = archive.len();
    let fixture = Fixture::start(archive.clone()).await;
    fixture.drop_after(&[total / 2, total / 10, total / 10, total / 10]);
    let root = tempfile::tempdir().unwrap();
    let sha = sha256_hex(&archive);
    let old = fixture.runtimes_at(root.path(), "26.0.0", &sha);
    old.install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap_err();
    assert_eq!(
        partial_files(root.path()),
        ["node-26.0.0-test", "node-26.0.0-test.json"]
    );

    // The pin moved on: the old half-download goes, the new one starts at 0.
    let new = fixture.runtimes_at(root.path(), "26.1.0", &sha);
    new.install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap();
    assert_eq!(fixture.seen().last().unwrap().range, None);
    assert!(partial_files(root.path()).is_empty());
}

#[tokio::test]
async fn an_older_private_copy_goes_once_the_new_one_is_in() {
    let archive = node_archive(5_000);
    let fixture = Fixture::start(archive.clone()).await;
    let root = tempfile::tempdir().unwrap();
    let sha = sha256_hex(&archive);
    for version in ["26.0.0", "26.1.0"] {
        fixture
            .runtimes_at(root.path(), version, &sha)
            .install(RuntimeKind::Node, fixture.client(), no_progress)
            .await
            .unwrap();
    }
    assert!(!root.path().join("node-26.0.0").exists());
    assert!(root.path().join("node-26.1.0").exists());
}

#[tokio::test]
async fn bad_hash_after_resume_redownloads_once() {
    let archive = node_archive(100_000);
    let total = archive.len();
    let fixture = Fixture::start(archive.clone()).await;
    // A first attempt that leaves half the file, and fails.
    fixture.drop_after(&[total / 2, total / 10, total / 10, total / 10]);
    let root = tempfile::tempdir().unwrap();
    let sha = sha256_hex(&archive);
    let runtimes = fixture.runtimes(root.path(), &sha);
    runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap_err();

    // The bytes on disk no longer match what the server will give for the
    // rest (it is the same file, but the partial was damaged).
    let partial = root.path().join(".partial/node-26.1.0-test");
    let mut bytes = std::fs::read(&partial).unwrap();
    bytes[10] ^= 0xff;
    std::fs::write(&partial, bytes).unwrap();

    let before = fixture.seen().len();
    runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap();
    let seen = fixture.seen();
    // One request resumed and failed the whole-file hash; one more started
    // from nothing and passed.
    assert_eq!(seen.len(), before + 2);
    assert!(seen[before].range.is_some());
    assert_eq!(seen[before + 1].range, None);
    assert!(root.path().join("node-26.1.0/bin/node").is_file());
}

#[tokio::test]
async fn a_complete_download_that_never_unpacked_is_not_fetched_again() {
    let archive = node_archive(20_000);
    let fixture = Fixture::start(archive.clone()).await;
    let root = tempfile::tempdir().unwrap();
    let sha = sha256_hex(&archive);
    let runtimes = fixture.runtimes(root.path(), &sha);
    runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap();

    // Put the complete download back, as if the Host died before unpacking.
    let partial_dir = root.path().join(".partial");
    std::fs::create_dir_all(&partial_dir).unwrap();
    std::fs::write(partial_dir.join("node-26.1.0-test"), &archive).unwrap();
    let car = Sidecar {
        url: fixture.url(),
        etag: Some("\"v1\"".into()),
        last_modified: None,
        total: Some(archive.len() as u64),
    };
    std::fs::write(
        partial_dir.join("node-26.1.0-test.json"),
        serde_json::to_vec(&car).unwrap(),
    )
    .unwrap();
    std::fs::remove_dir_all(root.path().join("node-26.1.0")).unwrap();

    let before = fixture.seen().len();
    runtimes
        .install(RuntimeKind::Node, fixture.client(), no_progress)
        .await
        .unwrap();
    assert_eq!(fixture.seen().len(), before);
    assert!(root.path().join("node-26.1.0/bin/node").is_file());
}
