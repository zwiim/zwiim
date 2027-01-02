//! Paths: one spelling for each folder, and where this user's things live.

use std::borrow::Cow;
use std::io;
use std::path::{Path, PathBuf};

#[cfg(unix)]
#[path = "paths/unix.rs"]
mod adapter;
#[cfg(windows)]
#[path = "paths/windows.rs"]
mod adapter;

/// The one path that names what `path` names now: absolute, links followed,
/// and on Windows in the letter case on disk. Store and compare this one.
///
/// It is the plain form, which other programs accept: never `\\?\C:\repo`,
/// unless the path is too long for any other.
pub fn resolve(path: impl AsRef<Path>) -> io::Result<PathBuf> {
    std::fs::canonicalize(path).map(plain)
}

/// `path`, which the system gave in full, as other programs accept it. For a
/// path that [`resolve`] did not make.
pub fn plain(path: PathBuf) -> PathBuf {
    adapter::plain(path)
}

/// Whether `path` is `dir` or in it, by their spelling alone. Windows does not
/// tell letter case or the two slashes apart.
pub fn contains(dir: &Path, path: &Path) -> bool {
    adapter::contains(dir, path)
}

/// Whether the two spell one path, as for [`contains`].
pub fn same(a: &Path, b: &Path) -> bool {
    contains(a, b) && contains(b, a)
}

/// A relative path as clients and Git write it, with `/` between its parts. A
/// `\` is a separator on Windows only; elsewhere it is part of a name.
pub fn with_slashes(path: &str) -> Cow<'_, str> {
    adapter::with_slashes(path)
}

/// `name` as this system can store it in a folder. Windows refuses some
/// characters and device names, and drops a dot at the end.
pub fn storable_name(name: &str) -> Cow<'_, str> {
    adapter::storable_name(name)
}

/// This user's home folder, as the programs they run find it.
pub fn home() -> Option<PathBuf> {
    std::env::home_dir().filter(|home| !home.as_os_str().is_empty())
}

/// `path` with a leading `~` replaced by the home folder; any other unchanged.
pub fn expand_home(path: &str) -> PathBuf {
    let rest = match path.strip_prefix('~') {
        Some("") => Some(""),
        Some(rest) => rest.strip_prefix(std::path::is_separator),
        None => None,
    };
    match (rest, home()) {
        (Some(""), Some(home)) => home,
        // More slashes would make it a path from the root.
        (Some(rest), Some(home)) => home.join(rest.trim_start_matches(std::path::is_separator)),
        _ => PathBuf::from(path),
    }
}

/// Where programs keep this user's data on this machine. Not the part of a
/// Windows profile that follows the user to others.
pub fn data_dir() -> Option<PathBuf> {
    dirs::data_local_dir()
}

#[cfg(test)]
#[path = "paths/tests.rs"]
mod tests;
