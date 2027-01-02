//! Files: readable by this user only, and replaced as a whole.

use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

#[cfg(unix)]
#[path = "files/unix.rs"]
mod adapter;
#[cfg(windows)]
#[path = "files/windows.rs"]
mod adapter;

/// Have `options` create a file that only this user can read. A file that is
/// there already keeps its access; see [`make_private`].
///
/// On Windows a new file takes the access of its folder, which is this user's
/// alone only inside their own profile.
pub fn private(options: &mut OpenOptions) -> &mut OpenOptions {
    adapter::private(options)
}

/// Let only this user read the file at `path`. Does nothing on Windows yet.
pub fn make_private(path: &Path) -> io::Result<()> {
    adapter::make_private(path)
}

/// Make the folder `path`, and those above it, for this user only. One that
/// is there already is closed to others. Access on Windows is as for
/// [`private`].
pub fn create_private_dir(path: &Path) -> io::Result<()> {
    adapter::create_private_dir(path)
}

/// Put `bytes` at `path`, for this user only. A reader or a crash sees the old
/// file or the new one, never a part. The folder must exist.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let part = part_of(path)?;
    let written = private(OpenOptions::new().write(true).create_new(true))
        .open(&part)
        .and_then(|mut file| {
            // Whatever the umask made of it.
            make_private(&part)?;
            file.write_all(bytes)?;
            file.sync_all()
        })
        .and_then(|()| replace(&part, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    written
}

/// A name beside `path` that no other write uses.
fn part_of(path: &Path) -> io::Result<PathBuf> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "not a file name"))?;
    let mut part = std::ffi::OsString::from(".");
    part.push(name);
    part.push(format!(
        ".{}-{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    Ok(path.with_file_name(part))
}

/// Move `from` to `to` in one step, over a file that is there. Both are on the
/// same volume.
///
/// Windows refuses while another program, often a virus scanner, holds either
/// one; this tries again for up to a second, blocking the thread.
pub fn replace(from: &Path, to: &Path) -> io::Result<()> {
    adapter::replace(from, to)
}

/// Have what was written to the file at `path` reach the disk.
pub fn flush(path: &Path) -> io::Result<()> {
    adapter::open_to_flush(path)?.sync_all()
}

/// Have the names in the folder `path` reach the disk, after a file in it was
/// made or moved. Windows has no such call, and needs none.
pub fn flush_dir(path: &Path) -> io::Result<()> {
    adapter::flush_dir(path)
}

#[cfg(test)]
#[path = "files/tests.rs"]
mod tests;
