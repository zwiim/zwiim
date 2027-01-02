//! The macOS Seatbelt launcher for local connectors (stdio design §6.5, r3
//! §5.4). A child starts under `sandbox-exec` with a profile generated for
//! this launch: `(deny default)`, then only the folders, program and one
//! loopback port the spec names. Its environment is built from scratch, it
//! leads its own process group, and it is never started without the profile:
//! where Seatbelt is missing or refuses, the launch fails.
//!
//! What a child may look at is named path by path: the metadata of the folders
//! above what it may read, so a path can be looked up, and nothing else. The
//! profile never allows metadata everywhere, so `stat ~/.ssh` is refused.
//!
//! Libraries the program links outside the system folders (a Homebrew Node
//! loads its dylibs from `/opt/homebrew`) are found in the program's Mach-O
//! headers, so only those files are readable, not the whole prefix. The rest
//! of the profile is what a stock Node needs to start and serve, found by
//! removing rules until it stopped: no Mach lookups, no `/usr/share`.

use std::collections::{HashSet, VecDeque};
use std::ffi::OsString;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::process::ExitStatus;
#[cfg(target_os = "macos")]
use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};

#[cfg(target_os = "macos")]
use tokio::io::AsyncReadExt;
#[cfg(target_os = "macos")]
use tokio::process::{ChildStderr, Command};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::task::JoinHandle;

const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";
/// What a child's stderr keeps, the end of it.
#[cfg(target_os = "macos")]
const STDERR_KEEP: usize = 8 * 1024;
/// Open files a child may have.
#[cfg(target_os = "macos")]
const NOFILE_LIMIT: u64 = 1024;
/// Where descriptors are marked close-on-exec at most, and where when the
/// open ones can't be listed. A process can hold at most `kern.maxfilesperproc`
/// (61440 on macOS).
#[cfg(target_os = "macos")]
const FD_SWEEP_MAX: i32 = 65_536;
/// How far past the highest open descriptor the sweep goes, for ones opened
/// between the look and the fork.
#[cfg(target_os = "macos")]
const FD_SWEEP_SLACK: i32 = 1024;

/// Read-only system paths. Node starts with none of these (its libraries
/// come from the dyld cache and the files named in its headers), so they are
/// there for other runtimes: system libraries and frameworks, and the CA
/// bundle a Python looks for. None holds user data.
const SYSTEM_READ: &[&str] = &["/usr/lib", "/System/Library", "/private/etc/ssl"];

/// Paths looked at, never read: the shared cache of system libraries dyld
/// checks for, and `/etc`, the link that `/etc/ssl` is found through.
const LOOKED_AT: &[&str] = &["/System/Cryptexes/OS", "/etc"];

/// Single files a Homebrew OpenSSL reads: its configuration when Node starts,
/// which Node stops with an error without, and its CA bundle, which a Node
/// built on it checks servers' certificates against. Without the bundle every
/// HTTPS request fails with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`.
const OPENSSL_CONFIG: &[&str] = &[
    "/opt/homebrew/etc/openssl@3/openssl.cnf",
    "/usr/local/etc/openssl@3/openssl.cnf",
    // A link to the bundle below, which is where OpenSSL looks first.
    "/opt/homebrew/etc/openssl@3/cert.pem",
    "/usr/local/etc/openssl@3/cert.pem",
    "/opt/homebrew/etc/ca-certificates/cert.pem",
    "/usr/local/etc/ca-certificates/cert.pem",
];

const NEEDS_MACOS: &str = "Local connectors need macOS";

/// Why local connectors can't run here.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct Unsupported(pub &'static str);

#[derive(Debug, thiserror::Error)]
pub enum LaunchError {
    #[error("local connectors can't run here: {0}")]
    Unsupported(#[from] Unsupported),
    #[error("the program path must be absolute: {0}")]
    RelativeProgram(PathBuf),
    /// A path the profile can't express safely.
    #[error("a path has a character the sandbox profile can't hold: {0}")]
    BadPath(PathBuf),
    #[error("the sandboxed program didn't start: {0}")]
    Spawn(#[source] io::Error),
}

/// Whether children can be sandboxed here.
pub fn supported() -> Result<(), Unsupported> {
    if !cfg!(target_os = "macos") {
        return Err(Unsupported(NEEDS_MACOS));
    }
    if !Path::new(SANDBOX_EXEC).exists() {
        return Err(Unsupported("This Mac has no /usr/bin/sandbox-exec"));
    }
    Ok(())
}

/// What one child may do. Everything else is refused by the profile.
#[derive(Clone)]
pub struct LaunchSpec {
    /// The executable, an absolute path. It may run.
    pub program: PathBuf,
    pub args: Vec<String>,
    /// The child's working folder; it needs to be one of the folders below.
    pub cwd: PathBuf,
    /// Readable and runnable: runtime roots, the package folder. A file or a
    /// folder.
    pub read: Vec<PathBuf>,
    /// Readable and writable: the child's home and tmp, approved write
    /// folders.
    pub read_write: Vec<PathBuf>,
    pub read_only_folders: Vec<PathBuf>,
    /// The Host's egress proxy, the only address the child may connect to;
    /// none for a child with no network at all.
    pub proxy_port: Option<u16>,
    /// The whole environment; nothing else is passed.
    pub env: Vec<(String, String)>,
    /// Whether the child may start processes. A server may not: its own
    /// process is all it gets, so nothing it starts can leave the group it is
    /// killed with. An install may, as npm and uv run helpers, and runs no
    /// package code.
    pub allow_subprocesses: bool,
}

// Values may be secrets, so only the names are shown.
impl std::fmt::Debug for LaunchSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<&str> = self.env.iter().map(|(name, _)| name.as_str()).collect();
        f.debug_struct("LaunchSpec")
            .field("program", &self.program)
            .field("args", &self.args)
            .field("cwd", &self.cwd)
            .field("read", &self.read)
            .field("read_write", &self.read_write)
            .field("read_only_folders", &self.read_only_folders)
            .field("proxy_port", &self.proxy_port)
            .field("env", &names)
            .field("allow_subprocesses", &self.allow_subprocesses)
            .finish()
    }
}

/// Starts sandboxed children. A trait so the code above it can be tested
/// without a real process.
pub trait Launch: Send + Sync {
    fn launch(&self, spec: &LaunchSpec) -> Result<Child, LaunchError>;
}

/// The real launcher.
pub struct Seatbelt;

impl Launch for Seatbelt {
    fn launch(&self, spec: &LaunchSpec) -> Result<Child, LaunchError> {
        launch(spec)
    }
}

/// The environment a child gets: only these names, plus `extra` for names not
/// set here. `home` and `tmp` are the child's own folders; `path_dirs` become
/// its `PATH`; every proxy variable points at the Host's proxy. A name in
/// `extra` that this sets is ignored, so a definition can't move the child
/// off the proxy or out of its folders.
pub fn child_env(
    home: &Path,
    tmp: &Path,
    path_dirs: &[PathBuf],
    proxy_url: &str,
    extra: &[(String, String)],
) -> Vec<(String, String)> {
    let path = std::env::join_paths(path_dirs)
        .unwrap_or_else(|_| OsString::new())
        .to_string_lossy()
        .into_owned();
    let mut env: Vec<(String, String)> = [
        ("PATH", path),
        ("HOME", home.to_string_lossy().into_owned()),
        ("TMPDIR", tmp.to_string_lossy().into_owned()),
        ("LANG", "en_US.UTF-8".to_string()),
        ("HTTPS_PROXY", proxy_url.to_string()),
        ("HTTP_PROXY", proxy_url.to_string()),
        ("ALL_PROXY", proxy_url.to_string()),
        ("https_proxy", proxy_url.to_string()),
        ("http_proxy", proxy_url.to_string()),
        ("NO_PROXY", String::new()),
        ("NODE_USE_ENV_PROXY", "1".to_string()),
        // Node 22 warns that its proxy support is experimental on every run;
        // that line would end every stderr shown for a failing server.
        ("NODE_OPTIONS", "--disable-warning=UNDICI-EHPA".to_string()),
        ("UV_NO_CONFIG", "1".to_string()),
        (
            "UV_CACHE_DIR",
            tmp.join("uv-cache").to_string_lossy().into_owned(),
        ),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_string(), value))
    .collect();
    for (name, value) in extra {
        if !env.iter().any(|(set, _)| set == name) {
            env.push((name.clone(), value.clone()));
        }
    }
    env
}

// -- the profile ------------------------------------------------------------

/// A string literal of the profile language. `None` when the path can't be
/// held in one: not UTF-8, or with a control character.
fn quote(path: &Path) -> Option<String> {
    let text = path.to_str()?;
    if text.chars().any(char::is_control) {
        return None;
    }
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        if c == '"' || c == '\\' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    Some(out)
}

/// The path with symlinks resolved, which is what the sandbox checks; a path
/// that doesn't exist yet stays as it is.
fn canonical(path: &Path) -> PathBuf {
    zwiim_platform::paths::resolve(path).unwrap_or_else(|_| path.to_path_buf())
}

/// A filter matching the file itself or everything below the folder.
fn filter(path: &Path) -> Option<String> {
    let path = canonical(path);
    let kind = if path.is_file() { "literal" } else { "subpath" };
    Some(format!("({kind} {})", quote(&path)?))
}

fn filters<'a>(paths: impl IntoIterator<Item = &'a PathBuf>) -> Vec<String> {
    paths.into_iter().filter_map(|path| filter(path)).collect()
}

/// The folders above `paths`, up to and including `/`, under the names given
/// and with symlinks resolved. A library is loaded by a name like
/// `/opt/homebrew/opt/libuv/lib/libuv.dylib`, where `libuv` is a link, and the
/// loader looks at the link itself.
fn ancestors<'a>(paths: impl IntoIterator<Item = &'a PathBuf>) -> HashSet<PathBuf> {
    let mut above = HashSet::new();
    for path in paths {
        for path in [path.clone(), canonical(path)] {
            above.extend(path.ancestors().skip(1).map(Path::to_path_buf));
        }
    }
    above
}

/// The links met on the way through `path`, each as the path it was found at,
/// the way the system resolves it: a link inside a link's target counts too.
fn symlinks_in(path: &Path) -> Vec<PathBuf> {
    let mut links = Vec::new();
    if !path.is_absolute() {
        return links;
    }
    let mut todo: Vec<OsString> = path
        .components()
        .skip(1)
        .map(|c| c.as_os_str().to_os_string())
        .collect();
    todo.reverse();
    let mut at = PathBuf::from("/");
    while let Some(name) = todo.pop() {
        if name == ".." {
            at.pop();
            continue;
        }
        if name == "." {
            continue;
        }
        at.push(&name);
        let is_link = std::fs::symlink_metadata(&at).is_ok_and(|m| m.file_type().is_symlink());
        if !is_link {
            continue;
        }
        links.push(at.clone());
        if links.len() > MAX_LINKS {
            break;
        }
        let Ok(target) = std::fs::read_link(&at) else {
            break;
        };
        at.pop();
        if target.is_absolute() {
            at = PathBuf::from("/");
        }
        let mut names: Vec<OsString> = target
            .components()
            .filter(|c| !matches!(c, Component::RootDir | Component::Prefix(_)))
            .map(|c| c.as_os_str().to_os_string())
            .collect();
        names.reverse();
        todo.extend(names);
    }
    links
}

/// `(allow <operation> <filters>)`, or nothing when there are no filters.
fn allow(out: &mut String, operation: &str, filters: &[String]) {
    if filters.is_empty() {
        return;
    }
    out.push_str(&format!("(allow {operation}\n"));
    for filter in filters {
        out.push_str(&format!("  {filter}\n"));
    }
    out.push_str(")\n");
}

/// The profile text for `spec`. Reads the program's headers to find the
/// libraries it loads from outside the system folders.
pub fn profile(spec: &LaunchSpec) -> String {
    let mut out = String::from("(version 1)\n(deny default)\n");

    let mut exec = filters(std::iter::once(&spec.program).chain(&spec.read));
    exec.sort();
    exec.dedup();
    allow(&mut out, "process-exec", &exec);
    if spec.allow_subprocesses {
        out.push_str("(allow process-fork)\n");
    }
    out.push_str("(allow signal (target same-sandbox))\n");

    let system: Vec<String> = SYSTEM_READ
        .iter()
        .filter_map(|path| quote(Path::new(path)).map(|q| format!("(subpath {q})")))
        .chain(
            OPENSSL_CONFIG
                .iter()
                .filter_map(|path| quote(Path::new(path)).map(|q| format!("(literal {q})"))),
        )
        .collect();
    allow(&mut out, "file-read*", &system);

    let libraries: Vec<PathBuf> = linked_libraries(&spec.program);
    let mut read = filters(
        spec.read
            .iter()
            .chain(&spec.read_write)
            .chain(&spec.read_only_folders)
            .chain(std::iter::once(&spec.program)),
    );
    read.extend(filters(&libraries));
    // A path may be named through links (a library is loaded by one like
    // `/opt/homebrew/opt/libuv/lib/libuv.dylib`); each link is looked at and
    // read as the name is walked. The links themselves, not what they lead to.
    for path in spec
        .read
        .iter()
        .chain(&spec.read_write)
        .chain(&spec.read_only_folders)
        .chain(std::iter::once(&spec.program))
        .chain(&libraries)
    {
        read.extend(
            symlinks_in(path)
                .iter()
                .filter_map(|link| quote(link).map(|q| format!("(literal {q})"))),
        );
    }
    read.sort();
    read.dedup();
    allow(&mut out, "file-read*", &read);

    // Looking a path up needs the metadata of the folders above it. They are
    // named one by one, literally: that tells whether the folder is there,
    // not what is in it, and `~/.ssh` is not above anything allowed.
    let system_paths: Vec<PathBuf> = SYSTEM_READ
        .iter()
        .chain(OPENSSL_CONFIG)
        .chain(LOOKED_AT)
        .map(PathBuf::from)
        .collect();
    let mut above: Vec<String> = ancestors(
        spec.read
            .iter()
            .chain(&spec.read_write)
            .chain(&spec.read_only_folders)
            .chain(std::iter::once(&spec.program))
            .chain(&libraries)
            .chain(&system_paths),
    )
    .into_iter()
    .filter_map(|path| quote(&path).map(|q| format!("(literal {q})")))
    .collect();
    above.extend(
        LOOKED_AT
            .iter()
            .filter_map(|path| quote(Path::new(path)).map(|q| format!("(literal {q})"))),
    );
    above.sort();
    above.dedup();
    allow(&mut out, "file-read-metadata", &above);
    // Node aborts at start without being able to open `/`. That shows the
    // names directly in the root (`Users`, `opt`) and nothing inside any of
    // them.
    out.push_str("(allow file-read-data (literal \"/\"))\n");

    let mut write = filters(&spec.read_write);
    write.push("(literal \"/dev/null\")".to_string());
    write.sort();
    write.dedup();
    allow(&mut out, "file-write*", &write);
    out.push_str("(allow file-read-data (literal \"/dev/null\"))\n");

    out.push_str("(allow sysctl-read)\n");
    if let Some(port) = spec.proxy_port {
        out.push_str(&format!(
            "(allow network-outbound (remote ip \"localhost:{port}\"))\n"
        ));
    }
    out
}

// -- libraries the program links --------------------------------------------

const FAT_MAGIC: u32 = 0xcafe_babe;
const MH_MAGIC_64: u32 = 0xfeed_facf;
const CPU_TYPE_X86_64: u32 = 0x0100_0007;
const CPU_TYPE_ARM64: u32 = 0x0100_000c;
const LC_LOAD_DYLIB: u32 = 0x0c;
const LC_LOAD_WEAK_DYLIB: u32 = 0x8000_0018;
const LC_RPATH: u32 = 0x8000_001c;
const LC_REEXPORT_DYLIB: u32 = 0x8000_001f;
const LC_LOAD_UPWARD_DYLIB: u32 = 0x8000_0023;
/// The most images followed, so a hostile or odd file can't make this loop.
const MAX_IMAGES: usize = 512;
/// The most links followed in one path.
const MAX_LINKS: usize = 40;

fn host_cpu() -> u32 {
    if cfg!(target_arch = "aarch64") {
        CPU_TYPE_ARM64
    } else {
        CPU_TYPE_X86_64
    }
}

/// The libraries `program` loads, and the ones those load, that live outside
/// `/usr/lib` and `/System`: the files themselves, under the names they are
/// loaded by. Best effort: a file that isn't a 64-bit Mach-O has none.
fn linked_libraries(program: &Path) -> Vec<PathBuf> {
    let program = canonical(program);
    let exe_dir = program.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut seen: HashSet<PathBuf> = HashSet::from([program.clone()]);
    let mut queue: VecDeque<PathBuf> = VecDeque::from([program]);
    let mut found = Vec::new();
    while let Some(image) = queue.pop_front() {
        if seen.len() > MAX_IMAGES {
            break;
        }
        let Some(header) = load_commands(&image) else {
            continue;
        };
        let loader_dir = image.parent().map(Path::to_path_buf).unwrap_or_default();
        let rpaths: Vec<PathBuf> = header
            .rpaths
            .iter()
            .map(|rpath| expand(rpath, &loader_dir, &exe_dir))
            .collect();
        for name in &header.libraries {
            let Some(path) = resolve(name, &loader_dir, &exe_dir, &rpaths) else {
                continue;
            };
            if path.starts_with("/usr/lib") || path.starts_with("/System") {
                continue;
            }
            if seen.insert(path.clone()) {
                found.push(path.clone());
                queue.push_back(path);
            }
        }
    }
    found
}

struct Dependencies {
    libraries: Vec<String>,
    rpaths: Vec<String>,
}

fn u32_at(bytes: &[u8], at: usize, big_endian: bool) -> Option<u32> {
    let raw: [u8; 4] = bytes.get(at..at + 4)?.try_into().ok()?;
    Some(if big_endian {
        u32::from_be_bytes(raw)
    } else {
        u32::from_le_bytes(raw)
    })
}

/// The library names and rpaths in the load commands of the file's slice for
/// this CPU.
fn load_commands(path: &Path) -> Option<Dependencies> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut start = [0u8; 4096];
    let read = file.read(&mut start).ok()?;
    let start = &start[..read];
    let mut slice_at = 0u64;
    if u32_at(start, 0, true)? == FAT_MAGIC {
        let count = u32_at(start, 4, true)? as usize;
        slice_at = (0..count.min(16)).find_map(|n| {
            let entry = 8 + n * 20;
            (u32_at(start, entry, true)? == host_cpu())
                .then(|| u32_at(start, entry + 8, true).map(u64::from))?
        })?;
        file.seek(SeekFrom::Start(slice_at)).ok()?;
    } else {
        file.seek(SeekFrom::Start(0)).ok()?;
    }
    let mut header = [0u8; 32];
    file.read_exact(&mut header).ok()?;
    if u32_at(&header, 0, false)? != MH_MAGIC_64 {
        return None;
    }
    let commands = u32_at(&header, 16, false)?;
    let size = u32_at(&header, 20, false)? as usize;
    if size > 1 << 20 {
        return None;
    }
    let mut bytes = vec![0u8; size];
    file.seek(SeekFrom::Start(slice_at + 32)).ok()?;
    file.read_exact(&mut bytes).ok()?;

    let mut out = Dependencies {
        libraries: Vec::new(),
        rpaths: Vec::new(),
    };
    let mut at = 0usize;
    for _ in 0..commands {
        let cmd = u32_at(&bytes, at, false)?;
        let len = u32_at(&bytes, at + 4, false)? as usize;
        if len < 8 || at + len > bytes.len() {
            return None;
        }
        // Both kinds hold the offset of a NUL-ended string, just after the
        // command's size.
        let name_at = u32_at(&bytes, at + 8, false)? as usize;
        let text = || {
            let raw = bytes.get(at + name_at..at + len)?;
            let end = raw.iter().position(|b| *b == 0).unwrap_or(raw.len());
            Some(String::from_utf8_lossy(&raw[..end]).into_owned())
        };
        match cmd {
            LC_LOAD_DYLIB | LC_LOAD_WEAK_DYLIB | LC_REEXPORT_DYLIB | LC_LOAD_UPWARD_DYLIB => {
                out.libraries.extend(text());
            }
            LC_RPATH => out.rpaths.extend(text()),
            _ => {}
        }
        at += len;
    }
    Some(out)
}

fn expand(name: &str, loader_dir: &Path, exe_dir: &Path) -> PathBuf {
    if let Some(rest) = name.strip_prefix("@loader_path") {
        loader_dir.join(rest.trim_start_matches('/'))
    } else if let Some(rest) = name.strip_prefix("@executable_path") {
        exe_dir.join(rest.trim_start_matches('/'))
    } else {
        PathBuf::from(name)
    }
}

/// The file a load command names, as the loader would find it, symlinks
/// resolved is not done here: the profile allows the name and the file.
fn resolve(name: &str, loader_dir: &Path, exe_dir: &Path, rpaths: &[PathBuf]) -> Option<PathBuf> {
    if let Some(rest) = name.strip_prefix("@rpath/") {
        return rpaths
            .iter()
            .map(|dir| dir.join(rest))
            .find(|path| path.exists());
    }
    let path = expand(name, loader_dir, exe_dir);
    (path.is_absolute() && path.exists()).then_some(path)
}

// -- the child --------------------------------------------------------------

/// A process the child started: its number and when it began, which tells it
/// from a later process given the same number.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct Descendant {
    pid: i32,
    started: (u64, u64),
}

/// The most processes followed below one child.
#[cfg(target_os = "macos")]
const MAX_DESCENDANTS: usize = 1024;

/// A running sandboxed child. Dropping it kills the whole process group, and
/// every process it was seen to start, which may have left the group.
pub struct Child {
    child: tokio::process::Child,
    pgid: i32,
    /// Everything seen below the child, as of the last [`Child::sample`].
    descendants: Mutex<Vec<Descendant>>,
    stdin: Option<ChildStdin>,
    stdout: Option<ChildStdout>,
    stderr: Arc<Mutex<Vec<u8>>>,
    drain: Option<JoinHandle<()>>,
}

/// Starts `spec.program` under Seatbelt. There is no way to start it without.
pub fn launch(spec: &LaunchSpec) -> Result<Child, LaunchError> {
    supported()?;
    if !spec.program.is_absolute() {
        return Err(LaunchError::RelativeProgram(spec.program.clone()));
    }
    let paths = [&spec.program, &spec.cwd]
        .into_iter()
        .chain(&spec.read)
        .chain(&spec.read_write)
        .chain(&spec.read_only_folders);
    for path in paths {
        if quote(path).is_none() {
            return Err(LaunchError::BadPath(path.clone()));
        }
    }
    spawn(spec)
}

#[cfg(not(target_os = "macos"))]
fn spawn(_spec: &LaunchSpec) -> Result<Child, LaunchError> {
    Err(Unsupported(NEEDS_MACOS).into())
}

#[cfg(target_os = "macos")]
fn spawn(spec: &LaunchSpec) -> Result<Child, LaunchError> {
    let mut command = Command::new(SANDBOX_EXEC);
    command
        .arg("-p")
        .arg(profile(spec))
        .arg(&spec.program)
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .env_clear()
        .envs(spec.env.iter().map(|(name, value)| (name, value)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .process_group(0);
    // Found here, where allocating is fine: between fork and exec it isn't.
    let sweep_to = descriptor_sweep_end();
    // SAFETY: only async-signal-safe calls (`setrlimit`, `fcntl`) run between
    // fork and exec, and nothing allocates.
    unsafe {
        command.pre_exec(move || {
            limit_descriptors(sweep_to);
            Ok(())
        });
    }
    let mut child = command.spawn().map_err(LaunchError::Spawn)?;
    let pgid = child.id().map_or(0, |pid| pid as i32);
    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = Arc::new(Mutex::new(Vec::new()));
    let drain = child
        .stderr
        .take()
        .map(|pipe| tokio::spawn(drain(pipe, stderr.clone())));
    Ok(Child {
        child,
        pgid,
        descendants: Mutex::new(Vec::new()),
        stdin,
        stdout,
        stderr,
        drain,
    })
}

/// The descriptor number below which every open descriptor of this process
/// lies, with some room: the highest one open now, plus [`FD_SWEEP_SLACK`].
/// Taken from the list of open descriptors, not from the limit on how many
/// may be open, which can be lower than a descriptor opened before it was
/// lowered. When the list can't be read, [`FD_SWEEP_MAX`].
#[cfg(target_os = "macos")]
fn descriptor_sweep_end() -> i32 {
    let size = std::mem::size_of::<libc::proc_fdinfo>() as i32;
    // SAFETY: a null buffer asks only for the size the list needs.
    let needed = unsafe {
        libc::proc_pidinfo(
            libc::getpid(),
            libc::PROC_PIDLISTFDS,
            0,
            std::ptr::null_mut(),
            0,
        )
    };
    if needed <= 0 {
        return FD_SWEEP_MAX;
    }
    // Room for descriptors opened since, by other threads.
    let mut fds = vec![
        libc::proc_fdinfo {
            proc_fd: 0,
            proc_fdtype: 0
        };
        (needed / size) as usize + 64
    ];
    // SAFETY: the buffer is `fds`, and its size in bytes is passed.
    let got = unsafe {
        libc::proc_pidinfo(
            libc::getpid(),
            libc::PROC_PIDLISTFDS,
            0,
            fds.as_mut_ptr().cast(),
            (fds.len() as i32) * size,
        )
    };
    if got <= 0 {
        return FD_SWEEP_MAX;
    }
    let highest = fds[..(got / size) as usize]
        .iter()
        .map(|fd| fd.proc_fd)
        .max()
        .unwrap_or(2);
    highest.saturating_add(FD_SWEEP_SLACK).min(FD_SWEEP_MAX)
}

/// Caps open files and marks every other inherited descriptor below
/// `sweep_to` close-on-exec, so the child sees only stdin, stdout and stderr.
/// Marking rather than closing keeps the spawn's own error pipe working until
/// the exec.
#[cfg(target_os = "macos")]
fn limit_descriptors(sweep_to: i32) {
    let limit = libc::rlimit {
        rlim_cur: NOFILE_LIMIT,
        rlim_max: NOFILE_LIMIT,
    };
    // SAFETY: plain system calls on integers and a valid struct.
    unsafe {
        for fd in 3..sweep_to {
            libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
        }
        // Lowering the hard limit can only fail if it's already lower.
        libc::setrlimit(libc::RLIMIT_NOFILE, &limit);
    }
}

/// Keeps the last [`STDERR_KEEP`] bytes of the pipe, reading until it closes
/// so the child never blocks on a full pipe.
#[cfg(target_os = "macos")]
async fn drain(mut pipe: ChildStderr, keep: Arc<Mutex<Vec<u8>>>) {
    let mut chunk = [0u8; 2048];
    while let Ok(n) = pipe.read(&mut chunk).await {
        if n == 0 {
            break;
        }
        let mut kept = keep.lock().unwrap_or_else(PoisonError::into_inner);
        kept.extend_from_slice(&chunk[..n]);
        if kept.len() > STDERR_KEEP {
            let excess = kept.len() - STDERR_KEEP;
            kept.drain(..excess);
        }
    }
}

impl Child {
    /// The child's stdout and stdin, for the MCP transport. Call once.
    pub fn stdio(&mut self) -> (ChildStdout, ChildStdin) {
        (
            self.stdout.take().expect("stdio() was already taken"),
            self.stdin.take().expect("stdio() was already taken"),
        )
    }

    /// The end of what the child wrote to stderr. May hold secret values the
    /// server echoed: redact it (`credentials::redact`) before it is logged
    /// or shown.
    pub fn stderr_tail(&self) -> String {
        String::from_utf8_lossy(&lock(&self.stderr)).into_owned()
    }

    /// Whether the child has exited, without waiting.
    pub fn has_exited(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }

    /// Waits for the child to exit, then kills anything it left running in its
    /// group.
    pub async fn wait(&mut self) -> io::Result<ExitStatus> {
        let status = self.child.wait().await?;
        self.kill_group();
        self.pgid = 0;
        Ok(status)
    }

    /// Kills the child and everything in its process group, then reaps it.
    pub async fn kill(mut self) {
        self.kill_group();
        let _ = self.child.wait().await;
        // Reaped: the group's number may be reused, so Drop mustn't signal it.
        self.pgid = 0;
    }

    /// Kills the group, and the processes the child started that left it
    /// (a `setsid` puts one in a group of its own). Where a launch allows
    /// processes, one started between the look and the kill is missed.
    fn kill_group(&mut self) {
        #[cfg(unix)]
        if self.pgid > 1 {
            self.sample();
            // SAFETY: signals a process group this child created.
            unsafe {
                libc::killpg(self.pgid, libc::SIGKILL);
            }
        }
        #[cfg(not(unix))]
        let _ = self.child.start_kill();
        #[cfg(target_os = "macos")]
        for seen in std::mem::take(&mut *lock(&self.descendants)) {
            // Only the process that was seen: its number may be another's now.
            if started(seen.pid) == Some(seen.started) {
                // SAFETY: signals one process by number.
                unsafe {
                    libc::kill(seen.pid, libc::SIGKILL);
                }
            }
        }
    }

    /// Looks for the processes below the child and the group's members, and
    /// remembers them with the ones already known that still run. Called on
    /// the watchdog's ticks and before a kill.
    #[cfg(target_os = "macos")]
    fn sample(&self) {
        if self.pgid <= 1 {
            return;
        }
        let mut seeds = group_pids(self.pgid);
        seeds.push(self.pgid);
        let mut known: Vec<Descendant> = lock(&self.descendants)
            .iter()
            .filter(|seen| started(seen.pid) == Some(seen.started))
            .copied()
            .collect();
        for pid in descendants_of(&seeds) {
            // The child's own pid is the group's: it is the first seed.
            if pid != self.pgid {
                if let Some(started) = started(pid) {
                    let seen = Descendant { pid, started };
                    if !known.contains(&seen) {
                        known.push(seen);
                    }
                }
            }
        }
        *lock(&self.descendants) = known;
    }

    #[cfg(not(target_os = "macos"))]
    fn sample(&self) {}

    /// Resident memory of the child, its group and the processes it started
    /// that left the group, for the watchdog. Also the watchdog's look at
    /// what the child started.
    #[cfg(target_os = "macos")]
    pub fn rss_bytes(&self) -> Option<u64> {
        if self.pgid <= 1 {
            return None;
        }
        self.sample();
        let mut pids = group_pids(self.pgid);
        pids.extend(lock(&self.descendants).iter().map(|seen| seen.pid));
        pids.sort_unstable();
        pids.dedup();
        if pids.is_empty() {
            return None;
        }
        let mut total = 0u64;
        for pid in pids {
            // SAFETY: `info` is a zeroed `proc_taskinfo` and its size is passed.
            let mut info: libc::proc_taskinfo = unsafe { std::mem::zeroed() };
            let size = std::mem::size_of::<libc::proc_taskinfo>() as i32;
            let got = unsafe {
                libc::proc_pidinfo(
                    pid,
                    libc::PROC_PIDTASKINFO,
                    0,
                    (&mut info as *mut libc::proc_taskinfo).cast(),
                    size,
                )
            };
            if got == size {
                total += info.pti_resident_size;
            }
        }
        Some(total)
    }

    #[cfg(not(target_os = "macos"))]
    pub fn rss_bytes(&self) -> Option<u64> {
        None
    }
}

fn lock<T>(cell: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    cell.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The members of process group `pgid`.
#[cfg(target_os = "macos")]
fn group_pids(pgid: i32) -> Vec<i32> {
    let mut pids = [0i32; 1024];
    // SAFETY: the buffer is `pids`, and its size in bytes is passed.
    let count = unsafe {
        libc::proc_listpgrppids(
            pgid,
            pids.as_mut_ptr().cast(),
            std::mem::size_of_val(&pids) as i32,
        )
    };
    // Unlike `proc_listpids`, this returns how many pids it wrote.
    pids[..(count.max(0) as usize).min(pids.len())].to_vec()
}

/// The direct children of `pid`.
#[cfg(target_os = "macos")]
fn child_pids(pid: i32) -> Vec<i32> {
    let mut pids = [0i32; 1024];
    // SAFETY: the buffer is `pids`, and its size in bytes is passed.
    let count = unsafe {
        libc::proc_listchildpids(
            pid,
            pids.as_mut_ptr().cast(),
            std::mem::size_of_val(&pids) as i32,
        )
    };
    pids[..(count.max(0) as usize).min(pids.len())].to_vec()
}

/// Every process below `seeds`, to any depth, the seeds not included.
#[cfg(target_os = "macos")]
fn descendants_of(seeds: &[i32]) -> Vec<i32> {
    let mut seen: HashSet<i32> = seeds.iter().copied().collect();
    let mut queue: VecDeque<i32> = seeds.iter().copied().collect();
    let mut found = Vec::new();
    while let Some(pid) = queue.pop_front() {
        for child in child_pids(pid) {
            if found.len() < MAX_DESCENDANTS && seen.insert(child) {
                found.push(child);
                queue.push_back(child);
            }
        }
    }
    found
}

/// When process `pid` began, `None` if it isn't there.
#[cfg(target_os = "macos")]
fn started(pid: i32) -> Option<(u64, u64)> {
    // SAFETY: `info` is a zeroed `proc_bsdinfo` and its size is passed.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let got = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast(),
            size,
        )
    };
    (got == size).then_some((info.pbi_start_tvsec, info.pbi_start_tvusec))
}

impl Drop for Child {
    fn drop(&mut self) {
        // `kill_on_drop` only reaches the child itself.
        self.kill_group();
        if let Some(drain) = self.drain.take() {
            drain.abort();
        }
    }
}

#[cfg(test)]
mod tests;
