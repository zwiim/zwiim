//! The package a local connector runs (stdio design §6.3): what a name and
//! version resolve to, and the pinned install of it.
//!
//! Resolving asks the npm registry or PyPI for the exact version's hashes,
//! which become the connector's pin. Installing runs npm or uv inside the
//! sandbox, through the egress proxy with rules for the registries only, with
//! scripts and source builds off, so no package code runs. Afterwards the
//! installed files are checked against the pin, and the package manager's lock
//! of the whole tree is handed back to be saved: a reinstall from that lock
//! gives the same tree or fails.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use http::header::HeaderMap;
use rand::distributions::Alphanumeric;
use rand::Rng;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use url::Url;

use super::proxy::{EgressProxy, RulesFn};
use super::runtimes::{FoundRuntime, RuntimeKind};
use super::seatbelt::{child_env, Launch, LaunchError, LaunchSpec};

use crate::connectors::definition::{exact_pep440, exact_semver, npm_name, pypi_name, Package};
use crate::connectors::egress::{
    EgressError, EgressGuard, EgressHttpClient, EndpointRule, NetworkClass, Resolver,
};

const NPM_REGISTRY: &str = "https://registry.npmjs.org";
const PYPI: &str = "https://pypi.org";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PackageKind {
    Npm,
    Pypi,
}

/// What a name and version resolve to.
#[derive(Clone, Debug, PartialEq)]
pub struct Resolved {
    /// The pin: exact version and hashes.
    pub package: Package,
    /// The commands the package offers, to pick from.
    pub bins: Vec<String>,
    pub description: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum PackageError {
    #[error("{0:?} isn't a package name")]
    BadName(String),
    #[error("{0:?} isn't an exact version")]
    BadVersion(String),
    #[error("the registry has no such package or version")]
    NotFound,
    #[error("the registry answered {0}")]
    Status(u16),
    #[error("the registry's answer isn't what was asked for: {0}")]
    Unexpected(String),
    #[error("this version has no published integrity hash")]
    NoIntegrity,
    #[error("this package needs building from source, which Zwiim doesn't allow")]
    NoWheel,
    /// The package has several commands and no name picks one.
    #[error("the package has several commands: {}", .0.join(", "))]
    PickBin(Vec<String>),
    #[error("the package has no command to run")]
    NoBin,
    #[error("the package has no command {0:?}")]
    UnknownBin(String),
    /// A package manager's step failed. `detail` is the end of what it said,
    /// with Zwiim's proxy credential removed.
    #[error("{step} failed: {detail}")]
    Step { step: &'static str, detail: String },
    /// What was installed isn't what the pin or the lock says.
    #[error("the installed package isn't the pinned one: {0}")]
    Mismatch(String),
    #[error("the install didn't reproduce the saved lock")]
    LockChanged,
    #[error("the package manager is missing from the {0} runtime")]
    NoTool(&'static str),
    #[error("a {0} package needs the {1} runtime")]
    WrongRuntime(&'static str, &'static str),
    #[error(transparent)]
    Launch(#[from] LaunchError),
    #[error(transparent)]
    Egress(#[from] EgressError),
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// Where the registries are asked. Only these two origins.
pub fn registry_rules() -> Vec<EndpointRule> {
    [NPM_REGISTRY, PYPI]
        .iter()
        .map(|origin| {
            EndpointRule::new(origin, false, NetworkClass::Public).expect("a fixed, valid origin")
        })
        .collect()
}

/// The client `resolve` is called with.
pub fn registry_client(resolver: Arc<dyn Resolver>) -> Result<EgressHttpClient, EgressError> {
    EgressHttpClient::new(Arc::new(EgressGuard::new(registry_rules(), resolver)))
}

fn check_name(kind: PackageKind, name: &str) -> Result<(), PackageError> {
    let ok = match kind {
        PackageKind::Npm => npm_name(name),
        PackageKind::Pypi => pypi_name(name),
    };
    ok.then_some(())
        .ok_or_else(|| PackageError::BadName(name.to_string()))
}

fn check_version(kind: PackageKind, version: &str) -> Result<(), PackageError> {
    let ok = match kind {
        PackageKind::Npm => exact_semver(version),
        PackageKind::Pypi => exact_pep440(version),
    };
    ok.then_some(())
        .ok_or_else(|| PackageError::BadVersion(version.to_string()))
}

/// Looks the package up. `version` is the exact version, or the latest when
/// `None`. The answer is only as trustworthy as the registry on its first
/// look: the pin it gives is what every install is checked against.
pub async fn resolve(
    http: &EgressHttpClient,
    kind: PackageKind,
    name: &str,
    version: Option<&str>,
) -> Result<Resolved, PackageError> {
    check_name(kind, name)?;
    if let Some(version) = version {
        check_version(kind, version)?;
    }
    let url = match kind {
        PackageKind::Npm => npm_url(name, version),
        PackageKind::Pypi => pypi_url(name, version),
    };
    let response = http.get(url, HeaderMap::new()).await?;
    match response.status().as_u16() {
        200 => {}
        404 => return Err(PackageError::NotFound),
        other => return Err(PackageError::Status(other)),
    }
    let body = response.bytes().await?;
    let doc: Value = serde_json::from_slice(&body)
        .map_err(|_| PackageError::Unexpected("not JSON".to_string()))?;
    match kind {
        PackageKind::Npm => parse_npm(&doc, name, version),
        PackageKind::Pypi => parse_pypi(&doc, name, version),
    }
}

/// One version's manifest, which holds its `dist.integrity` and `bin` without
/// the registry's whole history of the package.
fn npm_url(name: &str, version: Option<&str>) -> Url {
    // A scoped name's slash is encoded, as the registry expects.
    let name = name.replace('/', "%2f");
    Url::parse(&format!(
        "{NPM_REGISTRY}/{name}/{}",
        version.unwrap_or("latest")
    ))
    .expect("a checked name makes a URL")
}

fn pypi_url(name: &str, version: Option<&str>) -> Url {
    let url = match version {
        Some(version) => format!("{PYPI}/pypi/{name}/{version}/json"),
        None => format!("{PYPI}/pypi/{name}/json"),
    };
    Url::parse(&url).expect("a checked name makes a URL")
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// `@scope/name` is run as `name`.
pub(crate) fn unscoped(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

fn parse_npm(doc: &Value, name: &str, want: Option<&str>) -> Result<Resolved, PackageError> {
    if text(doc, "name") != Some(name) {
        return Err(PackageError::Unexpected("another package".to_string()));
    }
    let version = text(doc, "version")
        .filter(|got| want.is_none_or(|want| want == *got))
        .ok_or_else(|| PackageError::Unexpected("another version".to_string()))?;
    check_version(PackageKind::Npm, version)?;
    let integrity = doc
        .pointer("/dist/integrity")
        .and_then(Value::as_str)
        .filter(|integrity| integrity.starts_with("sha512-"))
        .ok_or(PackageError::NoIntegrity)?;
    let mut bins = npm_bins(doc, name);
    bins.sort();
    Ok(Resolved {
        package: Package::Npm {
            name: name.to_string(),
            version: version.to_string(),
            integrity: integrity.to_string(),
        },
        bins,
        description: text(doc, "description")
            .filter(|d| !d.is_empty())
            .map(str::to_string),
    })
}

/// A `bin` that is a string is the one command, named like the package.
pub(crate) fn npm_bins(manifest: &Value, name: &str) -> Vec<String> {
    match manifest.get("bin") {
        Some(Value::String(_)) => vec![unscoped(name).to_string()],
        Some(Value::Object(map)) => map.keys().cloned().collect(),
        _ => Vec::new(),
    }
}

fn parse_pypi(doc: &Value, name: &str, want: Option<&str>) -> Result<Resolved, PackageError> {
    let info = doc
        .get("info")
        .ok_or_else(|| PackageError::Unexpected("no info".to_string()))?;
    let got_name = text(info, "name").filter(|got| same_distribution(got, name));
    let got_name =
        got_name.ok_or_else(|| PackageError::Unexpected("another package".to_string()))?;
    let version = text(info, "version")
        .filter(|got| want.is_none_or(|want| want == *got))
        .ok_or_else(|| PackageError::Unexpected("another version".to_string()))?;
    check_version(PackageKind::Pypi, version)?;
    let mut sha256: Vec<String> = doc
        .get("urls")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|file| text(file, "packagetype") == Some("bdist_wheel"))
        .filter_map(|file| file.pointer("/digests/sha256")?.as_str())
        .map(str::to_ascii_lowercase)
        .collect();
    sha256.sort();
    sha256.dedup();
    if sha256.is_empty() {
        return Err(PackageError::NoWheel);
    }
    Ok(Resolved {
        package: Package::Pypi {
            name: got_name.to_string(),
            version: version.to_string(),
            sha256,
        },
        // The registry doesn't list a release's commands; the installed
        // package does. By default a package's command is named like it.
        bins: vec![got_name.to_string()],
        description: text(info, "summary")
            .filter(|d| !d.is_empty())
            .map(str::to_string),
    })
}

/// PEP 503: names are equal when they are equal in lower case with every run
/// of `-`, `_` and `.` taken as one `-`.
pub(crate) fn same_distribution(a: &str, b: &str) -> bool {
    normalized(a) == normalized(b)
}

pub(crate) fn normalized(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for c in name.chars() {
        if matches!(c, '-' | '_' | '.') {
            if !out.ends_with('-') {
                out.push('-');
            }
        } else {
            out.push(c.to_ascii_lowercase());
        }
    }
    out
}

/// The command to run: `given` if the package has it, else its only one, else
/// the one named like the package.
pub(crate) fn choose_bin(
    name: &str,
    bins: &[String],
    given: Option<&str>,
) -> Result<String, PackageError> {
    if let Some(given) = given {
        return bins
            .iter()
            .find(|bin| *bin == given)
            .cloned()
            .ok_or_else(|| PackageError::UnknownBin(given.to_string()));
    }
    match bins {
        [] => Err(PackageError::NoBin),
        [only] => Ok(only.clone()),
        many => many
            .iter()
            .find(|bin| *bin == unscoped(name) || same_distribution(bin, name))
            .cloned()
            .ok_or_else(|| PackageError::PickBin(many.to_vec())),
    }
}

// -- the connector's folder -------------------------------------------------

/// A local connector's folder under Zwiim's data: the installed package, what
/// an install keeps between attempts, and each child's own home and tmp.
///
/// ```text
/// pkg/                     the installed package
/// python/                  the Pythons uv fetched (PyPI packages)
/// cache/                   download caches, kept until an install succeeds
/// sessions/<id>/{home,tmp} a session's child
/// conn/{home,tmp}          the shared child of a connection-scoped server
/// ```
#[derive(Clone, Debug)]
pub struct ConnectorDir {
    pub id: String,
    pub root: PathBuf,
}

/// Keeps what is put in a path to letters, digits, `-` and `_`.
fn path_part(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

impl ConnectorDir {
    pub fn for_connector(id: &str) -> Self {
        Self::under(&crate::paths::zwiim_connectors_root(), id)
    }

    /// Connector `id`'s folder among the connectors' folders in `root`.
    pub fn under(root: &Path, id: &str) -> Self {
        Self::at(id, root.join(path_part(id)))
    }

    pub fn at(id: &str, root: PathBuf) -> Self {
        Self {
            id: id.to_string(),
            root,
        }
    }

    pub fn pkg(&self) -> PathBuf {
        self.root.join("pkg")
    }

    pub fn python(&self) -> PathBuf {
        self.root.join("python")
    }

    /// A session's home and tmp. Not created here.
    pub fn session(&self, sid: &str) -> (PathBuf, PathBuf) {
        let dir = self.root.join("sessions").join(path_part(sid));
        (dir.join("home"), dir.join("tmp"))
    }

    /// The home and tmp of the one child a connection-scoped server has.
    pub fn connection(&self) -> (PathBuf, PathBuf) {
        let dir = self.root.join("conn");
        (dir.join("home"), dir.join("tmp"))
    }

    /// Deletes everything of the connector's. Calling it again, or when there
    /// is nothing, is fine.
    pub async fn wipe(&self) -> io::Result<()> {
        match tokio::fs::remove_dir_all(&self.root).await {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

// -- install ----------------------------------------------------------------

/// How long one package manager step may run.
const STEP_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// How much of a failed step's stderr goes into the error.
const DETAIL_CHARS: usize = 1500;
/// The folder an install builds in until it has succeeded.
const BUILD_PREFIX: &str = "pkg.installing-";

/// A finished install.
#[derive(Clone, Debug)]
pub struct Installed {
    /// The file the server runs: a script of the package.
    pub bin_path: PathBuf,
    /// What runs it: Node, or the package's own Python. The files are
    /// scripts, so the sandbox, which runs only what it names, can't start
    /// them through their `#!` lines.
    pub interpreter: PathBuf,
    /// What the sandbox must let the server read and run besides the
    /// runtime: the package, and the Python its venv points to.
    pub read: Vec<PathBuf>,
    /// The package manager's lock of the whole tree, to save.
    pub lock_text: String,
    /// `sha256:<hex>` of `lock_text`, as the store keeps it.
    pub lock_sha256: String,
}

/// What starting an installed server takes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub bin_path: PathBuf,
    pub interpreter: PathBuf,
    pub read: Vec<PathBuf>,
}

impl Installed {
    pub fn entry(&self) -> Entry {
        Entry {
            bin_path: self.bin_path.clone(),
            interpreter: self.interpreter.clone(),
            read: self.read.clone(),
        }
    }
}

/// Kept in the package folder, so it is replaced with the package: which of
/// its files is the server, and what runs it.
const ENTRY_FILE: &str = ".zwiim-entry.json";

#[derive(serde::Serialize, serde::Deserialize)]
struct SavedEntry {
    /// The server's script, relative to the package folder.
    bin: PathBuf,
    python: bool,
}

/// How to start the server `dir` holds, from what its install saved, or
/// `None` when there is no finished install there. Nothing is read from the
/// registry or the runtime's tools, so a restart can relaunch without
/// installing.
pub async fn entry(dir: &ConnectorDir, rt: &FoundRuntime) -> Option<Entry> {
    let root = tokio::fs::canonicalize(&dir.root)
        .await
        .map(zwiim_platform::paths::plain)
        .ok()?;
    let pkg = root.join("pkg");
    let saved: SavedEntry =
        serde_json::from_str(&tokio::fs::read_to_string(pkg.join(ENTRY_FILE)).await.ok()?).ok()?;
    // The script stays inside the package, whatever the file says.
    if !saved
        .bin
        .components()
        .all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return None;
    }
    let bin_path = pkg.join(&saved.bin);
    let real = tokio::fs::canonicalize(&bin_path)
        .await
        .map(zwiim_platform::paths::plain)
        .ok()?;
    if !real.starts_with(
        tokio::fs::canonicalize(&pkg)
            .await
            .map(zwiim_platform::paths::plain)
            .ok()?,
    ) || !real.is_file()
    {
        return None;
    }
    let mut read = vec![pkg.clone()];
    let interpreter = if saved.python {
        read.push(root.join("python"));
        let python = pkg.join("venv/bin/python");
        tokio::fs::metadata(&python).await.ok()?;
        python
    } else {
        rt.bin.clone()
    };
    Some(Entry {
        bin_path,
        interpreter,
        read,
    })
}

/// Where an install gets its packages. The registries, unless a test points
/// it at a fixture.
#[derive(Clone)]
pub(crate) struct Sources {
    pub(crate) npm_registry: String,
    pub(crate) pypi_index: String,
    /// The origins the install may reach through the proxy.
    pub(crate) rules: Vec<EndpointRule>,
    /// More environment for the package manager, and more it may read.
    pub(crate) env: Vec<(String, String)>,
    pub(crate) read: Vec<PathBuf>,
}

impl Sources {
    fn registries() -> Self {
        let origin = |url: &str| {
            EndpointRule::new(url, false, NetworkClass::Public).expect("a fixed, valid origin")
        };
        Self {
            npm_registry: format!("{NPM_REGISTRY}/"),
            pypi_index: format!("{PYPI}/simple"),
            rules: vec![
                origin(NPM_REGISTRY),
                origin(PYPI),
                origin("https://files.pythonhosted.org"),
                // uv downloads a Python from Astral's mirror, or from GitHub,
                // which sends it on to its release host.
                origin("https://releases.astral.sh"),
                origin("https://github.com"),
                origin("https://release-assets.githubusercontent.com"),
                origin("https://objects.githubusercontent.com"),
            ],
            env: Vec::new(),
            read: Vec::new(),
        }
    }
}

/// Installs `pkg` into `dir/pkg`, running `rt` (Node for npm, uv for PyPI)
/// inside the sandbox with only the registries reachable. Nothing of the
/// package runs: npm skips install scripts and uv takes wheels only.
///
/// With no `lock` the dependency tree is resolved now, and its lock comes
/// back to be saved. With one, that lock is installed and must come out the
/// same. Either way the top-level package must be the pinned one, or the
/// install fails and nothing replaces what was there. A failed install keeps
/// its download caches so the next attempt fetches only what is missing;
/// a successful one removes them.
pub async fn install(
    dir: &ConnectorDir,
    rt: &FoundRuntime,
    pkg: &Package,
    bin: Option<&str>,
    lock: Option<&str>,
    launcher: &dyn Launch,
    proxy: &EgressProxy,
) -> Result<Installed, PackageError> {
    install_from(
        &Sources::registries(),
        dir,
        rt,
        pkg,
        bin,
        lock,
        launcher,
        proxy,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn install_from(
    sources: &Sources,
    dir: &ConnectorDir,
    rt: &FoundRuntime,
    pkg: &Package,
    bin: Option<&str>,
    lock: Option<&str>,
    launcher: &dyn Launch,
    proxy: &EgressProxy,
) -> Result<Installed, PackageError> {
    let (kind, name, version, wanted) = match pkg {
        Package::Npm { name, version, .. } => (PackageKind::Npm, name, version, RuntimeKind::Node),
        Package::Pypi { name, version, .. } => (PackageKind::Pypi, name, version, RuntimeKind::Uv),
    };
    check_name(kind, name)?;
    check_version(kind, version)?;
    if rt.kind != wanted {
        return Err(PackageError::WrongRuntime(kind_name(kind), wanted.name()));
    }

    tokio::fs::create_dir_all(&dir.root).await?;
    let root = tokio::fs::canonicalize(&dir.root)
        .await
        .map(zwiim_platform::paths::plain)?;
    remove_leftovers(&root).await;
    let cache = root.join("cache");
    // What an interrupted attempt left in these is of no use; the caches stay.
    for scratch in ["home", "tmp"] {
        let _ = tokio::fs::remove_dir_all(cache.join(scratch)).await;
    }
    let work = root.join(format!("{BUILD_PREFIX}{}", random_suffix()));
    for folder in [
        work.clone(),
        cache.join("npm"),
        cache.join("uv"),
        cache.join("home"),
        cache.join("tmp"),
        root.join("python"),
    ] {
        tokio::fs::create_dir_all(folder).await?;
    }

    let lease = proxy.install_lease(&dir.id, {
        let rules = sources.rules.clone();
        Arc::new(move || rules.clone()) as RulesFn
    });
    let job = Job {
        sources,
        rt,
        launcher,
        root: &root,
        work: &work,
        port: proxy.port(),
        proxy_url: lease.proxy_url(),
    };
    let built = match pkg {
        Package::Npm {
            name,
            version,
            integrity,
        } => job.npm(name, version, integrity, bin, lock).await,
        Package::Pypi {
            name,
            version,
            sha256,
        } => job.pypi(name, version, sha256, bin, lock).await,
    };
    drop(lease);
    let finished = match built {
        Ok(built) => match save_entry(&work, &built).await {
            Ok(()) => replace_pkg(&root, &work).await.map(|()| built),
            Err(e) => Err(e),
        },
        Err(e) => Err(e),
    };
    let built = match finished {
        Ok(built) => built,
        Err(e) => {
            let _ = tokio::fs::remove_dir_all(&work).await;
            for scratch in ["home", "tmp"] {
                let _ = tokio::fs::remove_dir_all(cache.join(scratch)).await;
            }
            return Err(e);
        }
    };
    // Installed: the caches did their job.
    let _ = tokio::fs::remove_dir_all(&cache).await;

    let pkg_dir = root.join("pkg");
    let mut read = vec![pkg_dir.clone()];
    if built.python {
        read.push(root.join("python"));
    }
    Ok(Installed {
        bin_path: pkg_dir.join(&built.bin),
        interpreter: if built.python {
            pkg_dir.join("venv/bin/python")
        } else {
            rt.bin.clone()
        },
        read,
        lock_sha256: format!("sha256:{:x}", Sha256::digest(built.lock.as_bytes())),
        lock_text: built.lock,
    })
}

fn kind_name(kind: PackageKind) -> &'static str {
    match kind {
        PackageKind::Npm => "npm",
        PackageKind::Pypi => "PyPI",
    }
}

fn random_suffix() -> String {
    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(10)
        .map(char::from)
        .collect()
}

/// Deletes the build folders an interrupted install left.
async fn remove_leftovers(root: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(root).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(BUILD_PREFIX)
        {
            let _ = tokio::fs::remove_dir_all(entry.path()).await;
        }
    }
}

/// Records in the build how to start it.
async fn save_entry(work: &Path, built: &Built) -> Result<(), PackageError> {
    let saved = SavedEntry {
        bin: built.bin.clone(),
        python: built.python,
    };
    let text = serde_json::to_string(&saved).map_err(io::Error::other)?;
    write(work, ENTRY_FILE, &text).await?;
    Ok(())
}

/// Puts the finished build in place of any package folder.
async fn replace_pkg(root: &Path, work: &Path) -> Result<(), PackageError> {
    let pkg = root.join("pkg");
    match tokio::fs::remove_dir_all(&pkg).await {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    tokio::fs::rename(work, &pkg).await?;
    Ok(())
}

/// What a build made, with paths inside the build folder.
struct Built {
    /// The server's script, relative to the package folder.
    bin: PathBuf,
    /// Run by the package's own Python rather than the runtime's binary.
    python: bool,
    lock: String,
}

struct Job<'a> {
    sources: &'a Sources,
    rt: &'a FoundRuntime,
    launcher: &'a dyn Launch,
    root: &'a Path,
    work: &'a Path,
    port: u16,
    proxy_url: String,
}

impl Job<'_> {
    fn cache(&self) -> PathBuf {
        self.root.join("cache")
    }

    /// The package manager's environment: the child's, with its caches in
    /// the connector's folder so they outlast a failed attempt.
    fn env(&self, extra: Vec<(String, String)>) -> Vec<(String, String)> {
        let cache = self.cache();
        let tool_dir = self.rt.bin.parent().map(Path::to_path_buf);
        let mut env = child_env(
            &cache.join("home"),
            &cache.join("tmp"),
            &tool_dir.into_iter().collect::<Vec<_>>(),
            &self.proxy_url,
            &extra
                .into_iter()
                .chain(self.sources.env.iter().cloned())
                .collect::<Vec<_>>(),
        );
        // `child_env` keeps uv's cache in the child's tmp. An install's lives
        // with the other cache.
        env.retain(|(name, _)| name != "UV_CACHE_DIR");
        env.push((
            "UV_CACHE_DIR".to_string(),
            cache.join("uv").to_string_lossy().into_owned(),
        ));
        env
    }

    /// `program` with `args` in the build folder, which, the caches and the
    /// Pythons it may write; `read` and the runtime it may run.
    fn spec(&self, program: PathBuf, args: Vec<String>, read: &[PathBuf]) -> LaunchSpec {
        let mut read_all = vec![self.rt.root.clone(), self.work.to_path_buf()];
        read_all.extend(read.iter().cloned());
        read_all.extend(self.sources.read.iter().cloned());
        let cache = self.cache();
        LaunchSpec {
            program,
            args,
            cwd: self.work.to_path_buf(),
            read: read_all,
            read_write: vec![
                self.work.to_path_buf(),
                cache.join("npm"),
                cache.join("uv"),
                cache.join("home"),
                cache.join("tmp"),
                self.root.join("python"),
            ],
            read_only_folders: Vec::new(),
            proxy_port: Some(self.port),
            env: Vec::new(),
            // npm and uv start helpers; no package's own code runs here.
            allow_subprocesses: true,
        }
    }

    /// Runs one step to its end. Its output is of no use but its failure.
    async fn run(
        &self,
        step: &'static str,
        mut spec: LaunchSpec,
        extra: Vec<(String, String)>,
    ) -> Result<(), PackageError> {
        spec.env = self.env(extra);
        let mut child = self.launcher.launch(&spec)?;
        let (mut stdout, stdin) = child.stdio();
        // Nothing to say to it; reading nothing stops it asking.
        drop(stdin);
        let drain = tokio::spawn(async move {
            let _ = tokio::io::copy(&mut stdout, &mut tokio::io::sink()).await;
        });
        let waited = tokio::time::timeout(STEP_TIMEOUT, child.wait()).await;
        let outcome = match waited {
            Ok(Ok(status)) if status.success() => Ok(()),
            Ok(Ok(status)) => Err(format!("it exited with {status}")),
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err("it took too long".to_string()),
        };
        drain.abort();
        match outcome {
            Ok(()) => Ok(()),
            Err(why) => {
                let tail = self.scrub(&child.stderr_tail());
                child.kill().await;
                let detail = if tail.trim().is_empty() { why } else { tail };
                Err(PackageError::Step { step, detail })
            }
        }
    }

    /// The end of `text`, without the proxy's address and credential.
    fn scrub(&self, text: &str) -> String {
        let mut text = text.replace(&self.proxy_url, "<proxy>");
        if let Some(token) = self
            .proxy_url
            .strip_prefix("http://zwiim:")
            .and_then(|rest| rest.split_once('@'))
            .map(|(token, _)| token)
        {
            text = text.replace(token, "<token>");
        }
        let start = text
            .char_indices()
            .rev()
            .nth(DETAIL_CHARS)
            .map_or(0, |(at, _)| at);
        text[start..].trim().to_string()
    }

    // -- npm --

    async fn npm(
        &self,
        name: &str,
        version: &str,
        integrity: &str,
        bin: Option<&str>,
        lock: Option<&str>,
    ) -> Result<Built, PackageError> {
        // npm itself is a script of the Node runtime, run by that Node.
        let tool = self.rt.bin.parent().map(|dir| dir.join("npm"));
        let cli = tool
            .and_then(|tool| zwiim_platform::paths::resolve(tool).ok())
            .ok_or(PackageError::NoTool("Node"))?;
        // `<npm>/bin/npm-cli.js`; Homebrew keeps npm outside Node's folder.
        let npm_dir = cli
            .parent()
            .and_then(Path::parent)
            .ok_or(PackageError::NoTool("Node"))?
            .to_path_buf();
        let cli_arg = cli
            .to_str()
            .ok_or(PackageError::NoTool("Node"))?
            .to_string();

        let mut dependencies = serde_json::Map::new();
        dependencies.insert(name.to_string(), json!(version));
        let manifest = json!({ "private": true, "dependencies": dependencies });
        write(self.work, "package.json", &manifest.to_string()).await?;
        let mut args = vec![cli_arg];
        let words: &[&str] = match lock {
            Some(lock) => {
                write(self.work, "package-lock.json", lock).await?;
                &["ci"]
            }
            None => &["install", "--save-exact"],
        };
        args.extend(words.iter().map(|word| word.to_string()));
        args.extend(
            ["--ignore-scripts", "--no-audit", "--no-fund"]
                .iter()
                .map(|flag| flag.to_string()),
        );
        args.extend(["--prefix".to_string(), path_text(self.work)?]);
        if lock.is_none() {
            args.push(format!("{name}@{version}"));
        }

        let cache = self.cache().join("npm");
        let extra = [
            ("npm_config_cache", path_text(&cache)?),
            ("npm_config_registry", self.sources.npm_registry.clone()),
            // The user's configuration is in the child's own empty home;
            // the machine's is swapped for a file that isn't there.
            (
                "npm_config_globalconfig",
                path_text(&self.cache().join("home").join("global-npmrc"))?,
            ),
            ("npm_config_ignore_scripts", "true".to_string()),
            ("npm_config_update_notifier", "false".to_string()),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_string(), value))
        .collect();
        let spec = self.spec(self.rt.bin.clone(), args, &[npm_dir]);
        self.run("npm install", spec, extra).await?;

        let lock_text = read(self.work, "package-lock.json").await?;
        if lock.is_some_and(|given| given != lock_text) {
            return Err(PackageError::LockChanged);
        }
        let bin_rel = self
            .check_npm(name, version, integrity, bin, &lock_text)
            .await?;
        Ok(Built {
            bin: bin_rel,
            python: false,
            lock: lock_text,
        })
    }

    /// The installed top-level package is the pinned one, by the lock's
    /// integrity and by its own manifest. Returns the script to run.
    async fn check_npm(
        &self,
        name: &str,
        version: &str,
        integrity: &str,
        bin: Option<&str>,
        lock_text: &str,
    ) -> Result<PathBuf, PackageError> {
        let lock: Value = serde_json::from_str(lock_text)
            .map_err(|_| PackageError::Mismatch("the lock isn't JSON".to_string()))?;
        let entry = lock.pointer(&format!(
            "/packages/{}",
            json_pointer(&format!("node_modules/{name}"))
        ));
        let locked = |key| entry.and_then(|entry| text(entry, key));
        if locked("integrity") != Some(integrity) {
            return Err(PackageError::Mismatch(format!(
                "{name} came with another integrity"
            )));
        }
        if locked("version") != Some(version) {
            return Err(PackageError::Mismatch(format!(
                "{name} came as another version"
            )));
        }
        let folder = format!("node_modules/{name}");
        let manifest: Value =
            serde_json::from_str(&read(self.work, &format!("{folder}/package.json")).await?)
                .map_err(|_| PackageError::Mismatch("its package.json isn't JSON".to_string()))?;
        if text(&manifest, "name") != Some(name) || text(&manifest, "version") != Some(version) {
            return Err(PackageError::Mismatch(format!(
                "{name}'s own manifest names another package or version"
            )));
        }

        let bins = npm_bins(&manifest, name);
        let bin = choose_bin(name, &bins, bin)?;
        let script = match manifest.get("bin") {
            Some(Value::String(path)) => path,
            Some(Value::Object(map)) => map.get(&bin).and_then(Value::as_str).unwrap_or(""),
            _ => "",
        };
        let rel = PathBuf::from(&folder).join(script);
        self.inside_work(&rel).await?;
        Ok(rel)
    }

    /// The file at `rel` in the build exists and stays inside the build, so
    /// a manifest can't point the server's command anywhere else.
    async fn inside_work(&self, rel: &Path) -> Result<(), PackageError> {
        let work = tokio::fs::canonicalize(self.work)
            .await
            .map(zwiim_platform::paths::plain)?;
        let found = tokio::fs::canonicalize(self.work.join(rel))
            .await
            .map(zwiim_platform::paths::plain)
            .ok();
        match found {
            Some(path) if path.starts_with(&work) && path.is_file() => Ok(()),
            _ => Err(PackageError::Mismatch(format!(
                "the command {} isn't a file of the package",
                rel.display()
            ))),
        }
    }

    // -- PyPI --

    async fn pypi(
        &self,
        name: &str,
        version: &str,
        sha256: &[String],
        bin: Option<&str>,
        lock: Option<&str>,
    ) -> Result<Built, PackageError> {
        let uv = self.rt.bin.clone();
        let pythons = self.root.join("python");
        let extra: Vec<(String, String)> = [
            // Only the Pythons uv fetched itself: they sit in the connector's
            // folder, where the sandbox can read them, and a machine's own
            // Python (often a stub) is never tried.
            ("UV_PYTHON_INSTALL_DIR", path_text(&pythons)?),
            ("UV_PYTHON_PREFERENCE", "only-managed".to_string()),
            ("UV_PYTHON_DOWNLOADS", "automatic".to_string()),
            ("UV_DEFAULT_INDEX", self.sources.pypi_index.clone()),
            ("UV_NO_PROGRESS", "1".to_string()),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_string(), value))
        .collect();
        let step = |args: &[&str]| {
            let args = args.iter().map(|arg| arg.to_string()).collect();
            self.spec(uv.clone(), args, std::slice::from_ref(&pythons))
        };

        self.run("uv venv", step(&["venv", "venv"]), extra.clone())
            .await?;
        let locked = match lock {
            Some(lock) => {
                // The saved lock is the pinned one: it has to come out of
                // the pinning below unchanged.
                if pin_lock(lock, name, version, sha256)? != lock {
                    return Err(PackageError::LockChanged);
                }
                write(self.work, "lock.txt", lock).await?;
                lock.to_string()
            }
            None => {
                write(self.work, "req.in", &format!("{name}=={version}\n")).await?;
                let compile = step(&[
                    "pip",
                    "compile",
                    "req.in",
                    "--generate-hashes",
                    "--only-binary",
                    ":all:",
                    "--no-header",
                    "--no-annotate",
                    "--python",
                    "venv/bin/python",
                    "-o",
                    "lock.txt",
                ]);
                self.run("uv pip compile", compile, extra.clone()).await?;
                let compiled = read(self.work, "lock.txt").await?;
                let pinned = pin_lock(&compiled, name, version, sha256)?;
                write(self.work, "lock.txt", &pinned).await?;
                pinned
            }
        };
        let install = step(&[
            "pip",
            "install",
            "--python",
            "venv/bin/python",
            "--require-hashes",
            "--only-binary",
            ":all:",
            "-r",
            "lock.txt",
        ]);
        self.run("uv pip install", install, extra).await?;

        let bins = self.console_scripts(name).await?;
        let bin = choose_bin(name, &bins, bin)?;
        let rel = PathBuf::from("venv/bin").join(&bin);
        self.inside_work(&rel).await?;
        Ok(Built {
            bin: rel,
            python: true,
            lock: locked,
        })
    }

    /// The commands the installed distribution declares.
    async fn console_scripts(&self, name: &str) -> Result<Vec<String>, PackageError> {
        let lib = self.work.join("venv/lib");
        let mut versions = tokio::fs::read_dir(&lib).await?;
        while let Some(python) = versions.next_entry().await? {
            let site = python.path().join("site-packages");
            let Ok(mut dists) = tokio::fs::read_dir(&site).await else {
                continue;
            };
            while let Some(dist) = dists.next_entry().await? {
                let file = dist.file_name().to_string_lossy().into_owned();
                // `<name>-<version>.dist-info`, with no `-` inside the name.
                let Some(stem) = file.strip_suffix(".dist-info") else {
                    continue;
                };
                if stem
                    .split('-')
                    .next()
                    .is_some_and(|n| same_distribution(n, name))
                {
                    let points = tokio::fs::read_to_string(dist.path().join("entry_points.txt"))
                        .await
                        .unwrap_or_default();
                    return Ok(console_scripts_of(&points));
                }
            }
        }
        Err(PackageError::Mismatch(format!(
            "{name} isn't among the installed packages"
        )))
    }
}

/// The names in the `[console_scripts]` section of an `entry_points.txt`.
fn console_scripts_of(entry_points: &str) -> Vec<String> {
    let mut in_section = false;
    let mut names = Vec::new();
    for line in entry_points.lines().map(str::trim) {
        if let Some(section) = line.strip_prefix('[') {
            in_section = section.trim_end_matches(']') == "console_scripts";
        } else if in_section && !line.is_empty() && !line.starts_with(['#', ';']) {
            if let Some((name, _)) = line.split_once('=') {
                names.push(name.trim().to_string());
            }
        }
    }
    names.sort();
    names
}

/// `lock` with the top-level package's hashes cut to the pinned ones, so uv
/// can only install a file the user confirmed. The package must be in the
/// lock at the pinned version with at least one pinned hash. Everything else
/// is as it was.
fn pin_lock(
    lock: &str,
    name: &str,
    version: &str,
    pinned: &[String],
) -> Result<String, PackageError> {
    let mismatch = |why: &str| PackageError::Mismatch(why.to_string());
    let mut out: Vec<String> = Vec::new();
    let mut found = false;
    let mut lines = lock.split('\n').peekable();
    while let Some(first) = lines.next() {
        let mut entry = vec![first];
        while entry.last().is_some_and(|line| line.ends_with('\\')) {
            match lines.next() {
                Some(next) => entry.push(next),
                None => break,
            }
        }
        let requirement = first.trim_end_matches('\\').trim();
        let is_package = requirement
            .split_once("==")
            .is_some_and(|(n, _)| same_distribution(n.trim(), name));
        if !is_package {
            out.extend(entry.iter().map(|line| line.to_string()));
            continue;
        }
        found = true;
        if requirement.split_once("==").map(|(_, v)| v.trim()) != Some(version) {
            return Err(mismatch("the lock has another version of the package"));
        }
        let kept: Vec<&str> = entry[1..]
            .iter()
            .map(|line| line.trim().trim_end_matches('\\').trim())
            .filter(|hash| {
                hash.strip_prefix("--hash=sha256:")
                    .is_some_and(|hex| pinned.iter().any(|pin| pin == hex))
            })
            .collect();
        if kept.is_empty() {
            return Err(mismatch("none of the package's files is the pinned one"));
        }
        out.push(format!("{requirement} \\"));
        for (at, hash) in kept.iter().enumerate() {
            let more = if at + 1 < kept.len() { " \\" } else { "" };
            out.push(format!("    {hash}{more}"));
        }
    }
    if !found {
        return Err(mismatch("the package isn't in the lock"));
    }
    Ok(out.join("\n"))
}

fn path_text(path: &Path) -> Result<String, PackageError> {
    path.to_str()
        .map(str::to_string)
        .ok_or_else(|| PackageError::Mismatch("a path isn't text".to_string()))
}

/// A JSON Pointer token for `text`.
fn json_pointer(text: &str) -> String {
    text.replace('~', "~0").replace('/', "~1")
}

async fn write(dir: &Path, name: &str, contents: &str) -> io::Result<()> {
    tokio::fs::write(dir.join(name), contents).await
}

async fn read(dir: &Path, name: &str) -> io::Result<String> {
    tokio::fs::read_to_string(dir.join(name)).await
}

#[cfg(test)]
pub(crate) mod tests;
