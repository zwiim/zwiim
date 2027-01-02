use std::os::unix::process::CommandExt;
use std::process::Command;

use super::State;

pub fn state(pid: u32) -> State {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        // No process can have it.
        return State::Gone;
    };
    // SAFETY: signal 0 is not sent; it only asks whether the process exists.
    if unsafe { libc::kill(pid, 0) } == 0 {
        return State::Running;
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::ESRCH) => State::Gone,
        // It exists, under another user.
        Some(libc::EPERM) => State::Running,
        _ => State::Unknown,
    }
}

pub fn hide_window(_command: &mut Command) {}

pub fn detach(command: &mut Command) {
    command.process_group(0);
}

/// A process group, led by the child.
#[derive(Debug)]
pub struct Tree(libc::pid_t);

impl Tree {
    pub fn prepare(command: &mut Command) {
        command.process_group(0);
    }

    pub fn of(pid: u32) -> Option<Self> {
        libc::pid_t::try_from(pid).ok().map(Self)
    }

    pub fn kill(self) {
        // SAFETY: the group was made by `prepare`. One that is gone is ESRCH.
        unsafe { libc::killpg(self.0, libc::SIGKILL) };
    }

    pub fn release(self) {}
}
