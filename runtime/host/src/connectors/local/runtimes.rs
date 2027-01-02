//! The Node and uv a local connector's package runs on (stdio design §6.2).
//! Two sources, the user's own first: a `node` or `uv` on `PATH` that is new
//! enough, else a private copy Zwiim downloads into its own data folder on one
//! click. The private copy is pinned in `runtimes.json` by URL and sha256, and
//! is never added to the user's `PATH`.
//!
//! The download resumes. It streams to a fixed partial file with a sidecar of
//! what the server said about it, asks for the rest with `Range` and
//! `If-Range` after a drop or a Host restart, retries by itself three times
//! and then pauses until `install` is called again. The sha256 is checked over
//! the whole file, never over pieces.
//!
//! Platform-agnostic: callers check the sandbox is supported before asking.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use http::header::{self, HeaderMap, HeaderValue};
use rand::distributions::Alphanumeric;
use rand::Rng;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use url::Url;

use crate::connectors::egress::{
    EgressError, EgressGuard, EgressHttpClient, EndpointRule, NetworkClass, Resolver,
};

const PINS: &str = include_str!("runtimes.json");

/// Largest download. Node's macOS archive is about 60 MB.
const MAX_DOWNLOAD_BYTES: u64 = 200 * 1024 * 1024;
/// A response that sends nothing for this long counts as a dropped connection.
const STALL: Duration = Duration::from_secs(30);
/// Waits before each of the three automatic retries.
const RETRY_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(4),
    Duration::from_secs(15),
];
/// Progress is reported at most this often, and once more at the end.
const PROGRESS_EVERY: Duration = Duration::from_millis(200);
/// How long `node --version` may take.
const VERSION_TIMEOUT: Duration = Duration::from_secs(5);

/// Oldest uv: the one that takes every flag package installs use.
const UV_FLOOR: Version = Version::new(0, 5, 0);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum RuntimeKind {
    Node,
    Uv,
}

impl RuntimeKind {
    pub fn name(self) -> &'static str {
        match self {
            RuntimeKind::Node => "node",
            RuntimeKind::Uv => "uv",
        }
    }

    /// What the user is told a connector needs.
    pub fn need(self) -> &'static str {
        match self {
            RuntimeKind::Node => "Node 22.21 or later",
            RuntimeKind::Uv => "uv 0.5 or later",
        }
    }

    /// Whether `version` can run what Zwiim runs. Node needs
    /// `NODE_USE_ENV_PROXY`: 22.21 on the 22 line, 24.5 on the 24 line, and
    /// anything from 25. Odd lines before 25 never had it.
    fn accepts(self, version: &Version) -> bool {
        match self {
            RuntimeKind::Node => match version.major {
                22 => *version >= Version::new(22, 21, 0),
                24 => *version >= Version::new(24, 5, 0),
                major => major >= 25,
            },
            RuntimeKind::Uv => *version >= UV_FLOOR,
        }
    }

    /// The runtime's executable inside its archive's top folder.
    fn bin_in(self, dir: &Path) -> PathBuf {
        match self {
            RuntimeKind::Node => dir.join("bin").join("node"),
            RuntimeKind::Uv => dir.join("uv"),
        }
    }
}

/// A runtime that can be run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FoundRuntime {
    pub kind: RuntimeKind,
    pub version: Version,
    /// The executable, symlinks resolved.
    pub bin: PathBuf,
    /// What the sandbox may read and execute: Zwiim's own install folder, or
    /// for a runtime of the user's the binary itself. A prefix like
    /// `/usr/local` or a home folder is never handed over whole; what else a
    /// Node needs (its libraries, npm) is named where it is used.
    pub root: PathBuf,
    /// Zwiim's own copy rather than the user's.
    pub private: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RuntimeState {
    Ready(FoundRuntime),
    /// Nothing usable. `found` is the version of the user's runtime when one
    /// exists but is too old.
    Missing {
        need: String,
        found: Option<String>,
    },
    Installing {
        done: u64,
        total: Option<u64>,
    },
    /// The download stopped part way and waits for `install` to be called
    /// again.
    Paused {
        done: u64,
        total: Option<u64>,
    },
}

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("no {0} download is pinned for this platform")]
    NoPin(&'static str),
    /// Retried three times already. Calling `install` again continues.
    #[error("the download paused at {done} bytes")]
    Paused { done: u64, total: Option<u64> },
    #[error("the server answered {0}")]
    Status(u16),
    #[error("the download isn't what Zwiim pinned")]
    Checksum,
    #[error("the download is larger than {MAX_DOWNLOAD_BYTES} bytes")]
    TooLarge,
    #[error("the archive isn't safe to unpack: {0}")]
    Archive(String),
    #[error(transparent)]
    Egress(#[from] EgressError),
    #[error(transparent)]
    Io(#[from] io::Error),
}

#[derive(Deserialize)]
pub(crate) struct Pins {
    node: Pin,
    uv: Pin,
}

#[derive(Deserialize)]
struct Pin {
    #[serde(deserialize_with = "version")]
    version: Version,
    #[serde(flatten)]
    downloads: HashMap<String, Download>,
}

/// semver's own serde support isn't enabled; the version is a plain string.
fn version<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Version, D::Error> {
    let text = String::deserialize(deserializer)?;
    Version::parse(&text).map_err(serde::de::Error::custom)
}

#[derive(Deserialize)]
struct Download {
    url: String,
    sha256: String,
}

/// The macOS builds the pins have; anything else has no private runtime.
fn host_platform() -> &'static str {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "darwin-arm64"
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "darwin-x64"
    } else {
        "unsupported"
    }
}

/// Where private runtimes may be downloaded from: Node's distribution site and
/// GitHub with its release asset hosts, which GitHub redirects downloads to.
pub fn download_rules() -> Vec<EndpointRule> {
    [
        "https://nodejs.org",
        "https://github.com",
        "https://release-assets.githubusercontent.com",
        "https://objects.githubusercontent.com",
    ]
    .iter()
    .map(|origin| {
        EndpointRule::new(origin, false, NetworkClass::Public).expect("a fixed, valid origin")
    })
    .collect()
}

/// The client private runtimes are downloaded with.
pub fn download_client(resolver: Arc<dyn Resolver>) -> Result<EgressHttpClient, EgressError> {
    EgressHttpClient::new(Arc::new(EgressGuard::new(download_rules(), resolver)))
}

/// What the server told us about the partial file, so a later request can ask
/// for the rest only if it is still the same file. The partial's own length is
/// how much there is.
#[derive(Serialize, Deserialize)]
struct Sidecar {
    url: String,
    etag: Option<String>,
    last_modified: Option<String>,
    total: Option<u64>,
}

impl Sidecar {
    /// The `If-Range` value: a strong ETag, else the modification time.
    fn validator(&self) -> Option<&str> {
        self.etag
            .as_deref()
            .filter(|etag| !etag.starts_with("W/"))
            .or(self.last_modified.as_deref())
    }
}

#[derive(Clone, Copy)]
enum Activity {
    Installing { done: u64, total: Option<u64> },
    Paused { done: u64, total: Option<u64> },
}

pub struct Runtimes {
    root: PathBuf,
    path_env: Option<OsString>,
    pins: Pins,
    platform: &'static str,
    retry_delays: [Duration; 3],
    locks: [tokio::sync::Mutex<()>; 2],
    activity: Mutex<HashMap<RuntimeKind, Activity>>,
}

impl Runtimes {
    /// Those of this computer's user, then Zwiim's own copies.
    pub fn of_this_computer() -> Self {
        Self::new(
            crate::paths::zwiim_runtimes_root(),
            Some(search_path(
                std::env::var_os("PATH"),
                zwiim_platform::paths::home().as_deref(),
            )),
        )
    }

    /// Private runtimes live under `root`. `path_env` is the `PATH` the user's
    /// runtimes are looked up on; `None` means there is none to look on.
    /// Leftovers of an interrupted unpack are deleted.
    pub fn new(root: PathBuf, path_env: Option<OsString>) -> Self {
        let pins = serde_json::from_str(PINS).expect("runtimes.json parses");
        Self::with_pins(root, path_env, pins, host_platform())
    }

    pub(crate) fn with_pins(
        root: PathBuf,
        path_env: Option<OsString>,
        pins: Pins,
        platform: &'static str,
    ) -> Self {
        if let Ok(entries) = std::fs::read_dir(&root) {
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().starts_with(".unpack-") {
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
        Self {
            root,
            path_env,
            pins,
            platform,
            retry_delays: RETRY_DELAYS,
            locks: Default::default(),
            activity: Mutex::default(),
        }
    }

    fn pin(&self, kind: RuntimeKind) -> &Pin {
        match kind {
            RuntimeKind::Node => &self.pins.node,
            RuntimeKind::Uv => &self.pins.uv,
        }
    }

    fn download(&self, kind: RuntimeKind) -> Result<&Download, RuntimeError> {
        self.pin(kind)
            .downloads
            .get(self.platform)
            .ok_or(RuntimeError::NoPin(kind.name()))
    }

    /// The private copy's folder.
    fn private_dir(&self, kind: RuntimeKind) -> PathBuf {
        self.root
            .join(format!("{}-{}", kind.name(), self.pin(kind).version))
    }

    fn partial_dir(&self) -> PathBuf {
        self.root.join(".partial")
    }

    /// The partial file's name is the pin: kind, version and platform.
    fn partial_name(&self, kind: RuntimeKind) -> String {
        format!(
            "{}-{}-{}",
            kind.name(),
            self.pin(kind).version,
            self.platform
        )
    }

    fn set_activity(&self, kind: RuntimeKind, activity: Option<Activity>) {
        let mut map = self.activity.lock().unwrap_or_else(PoisonError::into_inner);
        match activity {
            Some(activity) => map.insert(kind, activity),
            None => map.remove(&kind),
        };
    }

    /// The user's runtime if there is a usable one, else Zwiim's own, else
    /// what is happening or missing.
    pub async fn state(&self, kind: RuntimeKind) -> RuntimeState {
        let user = self.find_user(kind).await;
        if let Some((found, _)) = user.as_ref().filter(|(_, ok)| *ok) {
            return RuntimeState::Ready(found.clone());
        }
        if let Some(found) = self.find_private(kind).await {
            return RuntimeState::Ready(found);
        }
        let activity = *self
            .activity
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&kind)
            .unwrap_or(&Activity::Paused {
                done: 0,
                total: None,
            });
        match activity {
            Activity::Installing { done, total } => {
                return RuntimeState::Installing { done, total }
            }
            Activity::Paused { done, total } if done > 0 => {
                return RuntimeState::Paused { done, total }
            }
            Activity::Paused { .. } => {}
        }
        // After a Host restart nothing is in memory, but a partial file is.
        if let Some((done, total)) = self.saved_partial(kind).await {
            return RuntimeState::Paused { done, total };
        }
        RuntimeState::Missing {
            need: kind.need().to_string(),
            found: user.map(|(found, _)| found.version.to_string()),
        }
    }

    /// Downloads and unpacks the pinned runtime. Calling it again after
    /// [`RuntimeError::Paused`] or a Host restart continues the download.
    /// `progress` gets bytes done and the total when known.
    pub async fn install(
        &self,
        kind: RuntimeKind,
        http: Arc<EgressHttpClient>,
        progress: impl Fn(u64, Option<u64>) + Send + Sync,
    ) -> Result<FoundRuntime, RuntimeError> {
        let _one_at_a_time = self.locks[kind as usize].lock().await;
        let download = self.download(kind)?;
        if let Some(found) = self.find_private(kind).await {
            return Ok(found);
        }
        self.set_activity(
            kind,
            Some(Activity::Installing {
                done: 0,
                total: None,
            }),
        );
        let result = {
            // Whatever ends this, even a dropped future, ends "installing".
            let _installing = Installing(self, kind);
            self.install_pinned(kind, download, &http, &progress).await
        };
        if let Err(RuntimeError::Paused { done, total }) = &result {
            self.set_activity(
                kind,
                Some(Activity::Paused {
                    done: *done,
                    total: *total,
                }),
            );
        }
        result
    }

    async fn install_pinned(
        &self,
        kind: RuntimeKind,
        download: &Download,
        http: &EgressHttpClient,
        progress: &(impl Fn(u64, Option<u64>) + Send + Sync),
    ) -> Result<FoundRuntime, RuntimeError> {
        let partial_dir = self.partial_dir();
        tokio::fs::create_dir_all(&partial_dir).await?;
        let name = self.partial_name(kind);
        self.remove_other_partials(kind, &name).await;
        let files = Files {
            partial: partial_dir.join(&name),
            sidecar: partial_dir.join(format!("{name}.json")),
        };

        let outcome = self
            .fetch_checked(kind, download, http, &files, progress)
            .await;
        // A paused download is kept to resume; any other failure isn't.
        if outcome.is_err() && !matches!(outcome, Err(RuntimeError::Paused { .. })) {
            files.discard().await;
        }
        outcome?;

        let dir = self.private_dir(kind);
        let unpack = self.root.join(format!(".unpack-{}", random_suffix()));
        let archive = files.partial.clone();
        let (unpack_to, final_dir) = (unpack.clone(), dir.clone());
        let unpacked = tokio::task::spawn_blocking(move || {
            unpack_archive(&archive, &unpack_to, &final_dir, kind)
        })
        .await
        .map_err(|e| io::Error::other(e.to_string()))?;
        if let Err(e) = unpacked {
            let _ = tokio::fs::remove_dir_all(&unpack).await;
            return Err(e);
        }
        files.discard().await;
        self.remove_old_versions(kind).await;
        self.find_private(kind)
            .await
            .ok_or_else(|| RuntimeError::Archive(format!("no {} in the archive", kind.name())))
    }

    /// Downloads, then checks the sha256 over the whole file. A mismatch
    /// deletes the file and downloads once more from the start; a second
    /// mismatch is an error.
    async fn fetch_checked(
        &self,
        kind: RuntimeKind,
        download: &Download,
        http: &EgressHttpClient,
        files: &Files,
        progress: &(impl Fn(u64, Option<u64>) + Send + Sync),
    ) -> Result<(), RuntimeError> {
        for round in 0..2 {
            self.fetch(kind, download, http, files, progress).await?;
            if sha256_of(&files.partial).await? == download.sha256.to_ascii_lowercase() {
                return Ok(());
            }
            files.discard().await;
            if round == 1 {
                break;
            }
        }
        Err(RuntimeError::Checksum)
    }

    /// One download to completion: continues what the partial file has, and
    /// retries by itself after a network failure.
    async fn fetch(
        &self,
        kind: RuntimeKind,
        download: &Download,
        http: &EgressHttpClient,
        files: &Files,
        progress: &(impl Fn(u64, Option<u64>) + Send + Sync),
    ) -> Result<(), RuntimeError> {
        let mut report = Report {
            runtimes: self,
            kind,
            callback: progress,
            last: None,
        };
        let mut retries = 0;
        loop {
            match self.fetch_once(download, http, files, &mut report).await {
                Ok(()) => return Ok(()),
                Err(Failure::Restart) => files.discard().await,
                Err(Failure::Fatal(e)) => return Err(e),
                Err(Failure::Retry(e)) => {
                    let (done, total) = files.progress().await;
                    if retries == self.retry_delays.len() {
                        tracing::warn!("[runtimes] {} download paused: {e}", kind.name());
                        return Err(RuntimeError::Paused { done, total });
                    }
                    tokio::time::sleep(self.retry_delays[retries]).await;
                    retries += 1;
                }
            }
        }
    }

    async fn fetch_once(
        &self,
        download: &Download,
        http: &EgressHttpClient,
        files: &Files,
        report: &mut Report<'_, impl Fn(u64, Option<u64>) + Send + Sync>,
    ) -> Result<(), Failure> {
        let url = Url::parse(&download.url).map_err(|_| {
            Failure::Fatal(
                EgressError::NotAllowed {
                    origin: download.url.clone(),
                }
                .into(),
            )
        })?;
        let mut resume = files.resumable(&download.url).await;
        if let Some((len, car)) = &resume {
            if car.total == Some(*len) {
                report.update(*len, car.total, true);
                return Ok(());
            }
        }
        if resume.is_none() {
            files.discard().await;
        }

        let mut headers = HeaderMap::new();
        // The bytes on disk are the bytes on the wire.
        headers.insert(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("identity"),
        );
        if let Some((len, car)) = &resume {
            let validator = car.validator().unwrap_or_default();
            if let (Ok(range), Ok(if_range)) = (
                HeaderValue::from_str(&format!("bytes={len}-")),
                HeaderValue::from_str(validator),
            ) {
                headers.insert(header::RANGE, range);
                headers.insert(header::IF_RANGE, if_range);
            } else {
                resume = None;
                files.discard().await;
            }
        }

        let mut response = tokio::time::timeout(STALL, http.get(url, headers))
            .await
            .map_err(|_| {
                Failure::Retry(RuntimeError::Egress(EgressError::Transport(
                    "timed out".into(),
                )))
            })?
            .map_err(Failure::from_egress)?;
        let status = response.status().as_u16();
        let mut file;
        let (mut done, total);
        match (status, resume) {
            (206, Some((offset, mut car))) => {
                let range = content_range(response.headers());
                let same = response_etag(response.headers())
                    .zip(car.etag.as_deref())
                    .is_none_or(|(now, then)| now == then);
                match range {
                    Some((start, _, size)) if start == offset && same => {
                        if size.is_some() && size != car.total {
                            car.total = size;
                            files.save_sidecar(&car).await.map_err(Failure::io)?;
                        }
                        total = car.total;
                    }
                    // Not the rest of the file we hold.
                    _ => return Err(Failure::Restart),
                }
                done = offset;
                file = tokio::fs::OpenOptions::new()
                    .append(true)
                    .open(&files.partial)
                    .await
                    .map_err(Failure::io)?;
            }
            (200, _) => {
                // Whole file: a fresh download, or the server ignored the
                // range because the file changed or it can't give ranges.
                total = response
                    .headers()
                    .get(header::CONTENT_LENGTH)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<u64>().ok());
                let car = Sidecar {
                    url: download.url.clone(),
                    etag: response_etag(response.headers()).map(str::to_string),
                    last_modified: response
                        .headers()
                        .get(header::LAST_MODIFIED)
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_string),
                    total,
                };
                files.save_sidecar(&car).await.map_err(Failure::io)?;
                done = 0;
                file = tokio::fs::File::create(&files.partial)
                    .await
                    .map_err(Failure::io)?;
            }
            // What we asked from isn't there any more, or never was.
            (416, _) => return Err(Failure::Restart),
            (500..=599, _) | (429, _) => return Err(Failure::Retry(RuntimeError::Status(status))),
            _ => return Err(Failure::Fatal(RuntimeError::Status(status))),
        }

        report.update(done, total, true);
        let streamed = async {
            loop {
                let chunk = tokio::time::timeout(STALL, response.chunk())
                    .await
                    .map_err(|_| {
                        Failure::Retry(RuntimeError::Egress(EgressError::Transport(
                            "the connection stalled".into(),
                        )))
                    })?
                    .map_err(Failure::from_egress)?;
                let Some(chunk) = chunk else { return Ok(()) };
                done += chunk.len() as u64;
                if done > MAX_DOWNLOAD_BYTES {
                    return Err(Failure::Fatal(RuntimeError::TooLarge));
                }
                file.write_all(&chunk).await.map_err(Failure::io)?;
                report.update(done, total, false);
            }
        }
        .await;
        // What arrived before a failure stays for the next try.
        file.flush().await.map_err(Failure::io)?;
        report.update(done, total, true);
        streamed?;
        if total.is_some_and(|total| total != done) {
            return Err(Failure::Retry(RuntimeError::Egress(
                EgressError::Transport("the connection closed early".into()),
            )));
        }
        Ok(())
    }

    /// Partial files for another pin: an older version.
    async fn remove_other_partials(&self, kind: RuntimeKind, keep: &str) {
        let Ok(mut entries) = tokio::fs::read_dir(self.partial_dir()).await else {
            return;
        };
        let prefix = format!("{}-", kind.name());
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            let stem = name.strip_suffix(".json").unwrap_or(&name);
            if name.starts_with(&prefix) && stem != keep {
                let _ = tokio::fs::remove_file(entry.path()).await;
            }
        }
    }

    /// Older private copies, once the pinned one is in place.
    async fn remove_old_versions(&self, kind: RuntimeKind) {
        let Ok(mut entries) = tokio::fs::read_dir(&self.root).await else {
            return;
        };
        let prefix = format!("{}-", kind.name());
        let keep = self.private_dir(kind);
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(&prefix) && entry.path() != keep {
                let _ = tokio::fs::remove_dir_all(entry.path()).await;
            }
        }
    }

    /// How far a download that was left behind got, when it is for the
    /// current pin.
    async fn saved_partial(&self, kind: RuntimeKind) -> Option<(u64, Option<u64>)> {
        let download = self.download(kind).ok()?;
        let name = self.partial_name(kind);
        let files = Files {
            partial: self.partial_dir().join(&name),
            sidecar: self.partial_dir().join(format!("{name}.json")),
        };
        let (len, car) = files.resumable(&download.url).await?;
        Some((len, car.total))
    }

    async fn find_private(&self, kind: RuntimeKind) -> Option<FoundRuntime> {
        let dir = self.private_dir(kind);
        let bin = tokio::fs::canonicalize(kind.bin_in(&dir))
            .await
            .map(zwiim_platform::paths::plain)
            .ok()?;
        Some(FoundRuntime {
            kind,
            version: self.pin(kind).version.clone(),
            bin,
            root: tokio::fs::canonicalize(&dir)
                .await
                .map(zwiim_platform::paths::plain)
                .ok()?,
            private: true,
        })
    }

    /// Whether the folder holding `bin` is one the sandbox may be given a
    /// file of: not the disk, `/usr`, the home folder or what holds it, and
    /// not the user's keys or Zwiim's data.
    fn placed_safely(&self, bin: &Path) -> bool {
        let Some(home) = zwiim_platform::paths::home() else {
            return false;
        };
        placed_safely(
            bin,
            &home,
            &crate::connectors::definition::zwiim_data_dirs(),
        )
    }

    /// The runtime on `PATH`, and whether it is new enough. A usable one wins
    /// over an older one earlier on the `PATH`.
    async fn find_user(&self, kind: RuntimeKind) -> Option<(FoundRuntime, bool)> {
        let mut first = None;
        for dir in std::env::split_paths(self.path_env.as_deref()?) {
            let Ok(bin) = tokio::fs::canonicalize(dir.join(kind.name()))
                .await
                .map(zwiim_platform::paths::plain)
            else {
                continue;
            };
            let Some(version) = run_version(kind, &bin).await else {
                continue;
            };
            if !self.placed_safely(&bin) {
                tracing::warn!(
                    "[connectors] not using {}: it is in a place the sandbox must not read from",
                    bin.display()
                );
                continue;
            }
            let ok = kind.accepts(&version);
            let found = FoundRuntime {
                kind,
                version,
                root: bin.clone(),
                bin,
                private: false,
            };
            if ok {
                return Some((found, true));
            }
            first.get_or_insert((found, false));
        }
        first
    }
}

fn placed_safely(bin: &Path, home: &Path, data: &[PathBuf]) -> bool {
    let Some(dir) = bin.parent() else {
        return false;
    };
    if dir == Path::new("/") || dir == Path::new("/usr") {
        return false;
    }
    crate::connectors::definition::approve_folder_in(dir, home, data).is_ok()
}

/// Where the user's own `node` and `uv` are looked for: `path`, then the
/// folders package managers put them in. A Host started from the desktop app
/// doesn't get the `PATH` a terminal does, so Homebrew, nvm, Volta and the
/// like wouldn't be seen otherwise. No login shell is run to find out.
pub fn search_path(path: Option<OsString>, home: Option<&Path>) -> OsString {
    let mut dirs: Vec<PathBuf> = path
        .as_deref()
        .map(|p| std::env::split_paths(p).collect())
        .unwrap_or_default();
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    if let Some(home) = home {
        dirs.extend([".local/bin", ".cargo/bin", ".volta/bin"].map(|d| home.join(d)));
        dirs.extend(newest_nvm_node(home));
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

/// `bin` of the newest Node nvm installed (`~/.nvm/versions/node/v22.11.0`).
fn newest_nvm_node(home: &Path) -> Option<PathBuf> {
    std::fs::read_dir(home.join(".nvm/versions/node"))
        .ok()?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name();
            let version = Version::parse(name.to_str()?.strip_prefix('v')?).ok()?;
            Some((version, e.path().join("bin")))
        })
        .max()
        .map(|(_, bin)| bin)
}

/// Clears a runtime's activity when it goes out of scope.
struct Installing<'a>(&'a Runtimes, RuntimeKind);

impl Drop for Installing<'_> {
    fn drop(&mut self) {
        self.0.set_activity(self.1, None);
    }
}

/// Where a download's file and sidecar are.
struct Files {
    partial: PathBuf,
    sidecar: PathBuf,
}

impl Files {
    async fn discard(&self) {
        let _ = tokio::fs::remove_file(&self.partial).await;
        let _ = tokio::fs::remove_file(&self.sidecar).await;
    }

    async fn save_sidecar(&self, car: &Sidecar) -> io::Result<()> {
        let text = serde_json::to_vec(car).map_err(io::Error::other)?;
        tokio::fs::write(&self.sidecar, text).await
    }

    /// The partial file's length and sidecar, if they are for `url` and there
    /// is something to continue from: some bytes and a way to tell the file
    /// hasn't changed.
    async fn resumable(&self, url: &str) -> Option<(u64, Sidecar)> {
        let car: Sidecar =
            serde_json::from_slice(&tokio::fs::read(&self.sidecar).await.ok()?).ok()?;
        let len = tokio::fs::metadata(&self.partial).await.ok()?.len();
        let fits = car.total.is_none_or(|total| len <= total);
        (car.url == url && len > 0 && fits && car.validator().is_some()).then_some((len, car))
    }

    /// How much is on disk and how much there will be.
    async fn progress(&self) -> (u64, Option<u64>) {
        let len = tokio::fs::metadata(&self.partial)
            .await
            .map_or(0, |m| m.len());
        let total = match tokio::fs::read(&self.sidecar).await {
            Ok(bytes) => serde_json::from_slice::<Sidecar>(&bytes)
                .ok()
                .and_then(|car| car.total),
            Err(_) => None,
        };
        (len, total)
    }
}

/// Why one attempt at the download ended.
enum Failure {
    /// The network failed or the server was busy: try again, resuming.
    Retry(RuntimeError),
    /// The partial file can't be continued: start from nothing, at once.
    Restart,
    Fatal(RuntimeError),
}

impl Failure {
    fn from_egress(error: EgressError) -> Self {
        match error {
            EgressError::Transport(_) | EgressError::Connect(_) | EgressError::Resolve { .. } => {
                Failure::Retry(error.into())
            }
            other => Failure::Fatal(other.into()),
        }
    }

    fn io(error: io::Error) -> Self {
        Failure::Fatal(error.into())
    }
}

/// Tells the caller and `state` how far the download is, not too often.
struct Report<'a, F> {
    runtimes: &'a Runtimes,
    kind: RuntimeKind,
    callback: &'a F,
    last: Option<Instant>,
}

impl<F: Fn(u64, Option<u64>)> Report<'_, F> {
    fn update(&mut self, done: u64, total: Option<u64>, force: bool) {
        let due = self.last.is_none_or(|at| at.elapsed() >= PROGRESS_EVERY);
        if !(force || due) {
            return;
        }
        self.last = Some(Instant::now());
        self.runtimes
            .set_activity(self.kind, Some(Activity::Installing { done, total }));
        (self.callback)(done, total);
    }
}

fn response_etag(headers: &HeaderMap) -> Option<&str> {
    headers.get(header::ETAG)?.to_str().ok()
}

/// `bytes <start>-<end>/<size>`: the start, the end and the size if given.
fn content_range(headers: &HeaderMap) -> Option<(u64, u64, Option<u64>)> {
    let value = headers.get(header::CONTENT_RANGE)?.to_str().ok()?;
    let (span, size) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = span.split_once('-')?;
    Some((start.parse().ok()?, end.parse().ok()?, size.parse().ok()))
}

fn random_suffix() -> String {
    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(10)
        .map(char::from)
        .collect()
}

async fn sha256_of(path: &Path) -> io::Result<String> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let mut file = std::fs::File::open(path)?;
        let mut hasher = Sha256::new();
        io::copy(&mut file, &mut hasher)?;
        Ok(format!("{:x}", hasher.finalize()))
    })
    .await
    .map_err(|e| io::Error::other(e.to_string()))?
}

/// `<bin> --version`, run with nothing inherited from the Host.
async fn run_version(kind: RuntimeKind, bin: &Path) -> Option<Version> {
    let output = tokio::time::timeout(
        VERSION_TIMEOUT,
        tokio::process::Command::new(bin)
            .arg("--version")
            .env_clear()
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_version(kind, &String::from_utf8_lossy(&output.stdout))
}

/// `v24.6.0` for Node, `uv 0.9.5 (Homebrew 2025-10-07)` for uv.
fn parse_version(kind: RuntimeKind, output: &str) -> Option<Version> {
    let word = match kind {
        RuntimeKind::Node => output.trim().strip_prefix('v')?,
        RuntimeKind::Uv => output
            .trim()
            .strip_prefix("uv ")?
            .split_whitespace()
            .next()?,
    };
    Version::parse(word).ok()
}

/// Unpacks `archive` into `unpack`, then moves its one top folder to `dest`.
/// Nothing is at `dest` unless all of it unpacked.
fn unpack_archive(
    archive: &Path,
    unpack: &Path,
    dest: &Path,
    kind: RuntimeKind,
) -> Result<(), RuntimeError> {
    std::fs::create_dir_all(unpack)?;
    let file = std::fs::File::open(archive)?;
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(file));
    let mut links: Vec<PathBuf> = Vec::new();
    for entry in tar.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        let refuse = |why: &str| RuntimeError::Archive(format!("{}: {why}", path.display()));
        if !is_plain(&path) {
            return Err(refuse("the path leaves the folder"));
        }
        // Nothing may be written through a link.
        if path
            .ancestors()
            .skip(1)
            .any(|a| links.iter().any(|l| l == a))
        {
            return Err(refuse("the path goes through a link"));
        }
        let kind_of = entry.header().entry_type();
        if kind_of.is_symlink() || kind_of.is_hard_link() {
            let target = entry
                .link_name()?
                .ok_or_else(|| refuse("a link without a target"))?
                .into_owned();
            // A symlink's target is relative to the folder it sits in; a hard
            // link's to the archive's root. Both must stay in the top folder,
            // which is all that is kept.
            let inside = if kind_of.is_symlink() {
                let below_top = path
                    .parent()
                    .map_or(0, |p| p.components().count().saturating_sub(1));
                stays_inside(below_top, &target)
            } else {
                is_plain(&target)
            };
            if !inside {
                return Err(refuse("the link leaves the folder"));
            }
            links.push(path.clone());
        } else if kind_of.is_pax_global_extensions() {
            // Notes about the archive as a whole, not a file.
            continue;
        } else if !(kind_of.is_file() || kind_of.is_dir()) {
            return Err(refuse("not a file, folder or link"));
        }
        if !entry.unpack_in(unpack)? {
            return Err(refuse("the path leaves the folder"));
        }
    }
    let mut tops = std::fs::read_dir(unpack)?.collect::<Result<Vec<_>, _>>()?;
    let top = match tops.pop() {
        Some(top) if tops.is_empty() && top.path().is_dir() => top.path(),
        _ => return Err(RuntimeError::Archive("expected one top folder".into())),
    };
    if !kind.bin_in(&top).is_file() {
        return Err(RuntimeError::Archive(format!(
            "no {} in the archive",
            kind.name()
        )));
    }
    // A folder with no executable is what an interrupted older attempt left.
    if dest.exists() {
        std::fs::remove_dir_all(dest)?;
    }
    std::fs::rename(&top, dest)?;
    std::fs::remove_dir_all(unpack)?;
    Ok(())
}

/// A relative path made only of names: no root, no drive, no `..`.
fn is_plain(path: &Path) -> bool {
    path.components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

/// Whether `target`, a symlink's content, stays inside the top folder when
/// resolved from a folder `depth` levels below it. `..` may only come first,
/// so the check doesn't depend on what the names in between are.
fn stays_inside(mut depth: usize, target: &Path) -> bool {
    let mut leading = true;
    for component in target.components() {
        match component {
            Component::ParentDir if leading => match depth.checked_sub(1) {
                Some(up) => depth = up,
                None => return false,
            },
            Component::Normal(_) => leading = false,
            Component::CurDir => {}
            _ => return false,
        }
    }
    true
}

#[cfg(test)]
mod tests;
