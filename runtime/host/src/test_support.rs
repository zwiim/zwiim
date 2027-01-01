//! What tests need from the operating system, the same on each one.

use std::path::Path;

use crate::acp::scratch_dir::{probe_pid, PidState};

/// Let the script at `path` be run. Windows has no such permission: Git runs
/// its hooks and helpers there by their `#!` line, and nothing else does.
pub(crate) fn make_executable(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// A symlink at `link` to `target`. Windows needs Developer Mode or an
/// administrator for it.
pub(crate) fn symlink(target: impl AsRef<Path>, link: impl AsRef<Path>) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    if target.as_ref().is_dir() {
        std::os::windows::fs::symlink_dir(target, link).unwrap();
    } else {
        std::os::windows::fs::symlink_file(target, link).unwrap();
    }
}

/// Whether process `pid` still exists.
pub(crate) fn process_exists(pid: u32) -> bool {
    probe_pid(pid) == PidState::Alive
}

/// Ask process `pid`, which the test started, to end; on Windows, end it.
/// Whether that worked.
pub(crate) fn terminate(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // SAFETY: signalling a process the test started.
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) == 0 }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, TerminateProcess, PROCESS_TERMINATE,
        };
        // SAFETY: the handle is checked, and closed once.
        unsafe {
            let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if handle.is_null() {
                return false;
            }
            let ended = TerminateProcess(handle, 1) != 0;
            CloseHandle(handle);
            ended
        }
    }
}
