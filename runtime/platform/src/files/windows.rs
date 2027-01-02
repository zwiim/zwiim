use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;
use std::time::Duration;

use windows_sys::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
};

/// Waits between tries, doubling: 635 ms in all.
const FIRST_WAIT: Duration = Duration::from_millis(5);
const TRIES: u32 = 8;

pub fn private(options: &mut OpenOptions) -> &mut OpenOptions {
    options
}

pub fn make_private(_path: &Path) -> io::Result<()> {
    Ok(())
}

pub fn create_private_dir(path: &Path) -> io::Result<()> {
    std::fs::create_dir_all(path)
}

pub fn replace(from: &Path, to: &Path) -> io::Result<()> {
    for turn in 0..TRIES - 1 {
        match std::fs::rename(from, to) {
            Err(e) if held_by_another(&e) => std::thread::sleep(FIRST_WAIT * 2u32.pow(turn)),
            done => return done,
        }
    }
    std::fs::rename(from, to)
}

/// Access denied is also how Windows reports a file that is being deleted, or
/// a folder with an open file in it.
fn held_by_another(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error().map(|code| code as u32),
        Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)
    )
}

/// Flushing needs the right to write.
pub fn open_to_flush(path: &Path) -> io::Result<File> {
    OpenOptions::new().write(true).open(path)
}

pub fn flush_dir(_path: &Path) -> io::Result<()> {
    Ok(())
}
