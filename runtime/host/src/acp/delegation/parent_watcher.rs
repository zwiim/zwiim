// Modified from upstream Apache-2.0 source; see NOTICE.
//! Self-cleanup watchdog for `zwiim-mcp`.
//!
//! On Windows, child processes don't die with their parent automatically.
//! On Unix the kernel closes the inherited pipe ends so `stdin` reads EOF
//! and the loop exits — usually. In both worlds a misbehaving intermediate
//! (agent CLI that hangs, parent Zwiim crash that orphans the agent) can
//! leave `zwiim-mcp` running forever, holding open the binary file and a
//! companion connection that no one will ever read from.
//!
//! When the parent Zwiim / zwiim-host passes `--parent-pid <pid>` on
//! the command line, `zwiim-mcp` spawns this watchdog. It polls the OS
//! every couple of seconds and, the moment the parent PID stops existing,
//! tears down the process. Polling (vs. a kernel notification) keeps the
//! implementation tiny and identical across platforms; the 2 s tick is
//! invisible next to the other work `zwiim-mcp` does.
//!
//! The check is intentionally not exposed as a long-lived handle — there
//! is no graceful "stop watching" path because the only outcome is
//! `process::exit`.
//!
//! Backward compatibility: the `--parent-pid` flag is optional. Older
//! parents that don't pass it get today's behavior (no watchdog).

use std::time::Duration;

use zwiim_platform::process;

/// Default polling cadence. Fast enough that a stale `zwiim-mcp.exe`
/// releases its file handle well before a follow-up install retry, slow
/// enough that the poll cost is invisible.
pub const DEFAULT_POLL_INTERVAL: Duration = Duration::from_secs(2);

/// Whether the parent `pid` still runs. An answer the system would not give
/// counts as yes, so a permission glitch can't end `zwiim-mcp` while the parent
/// is in fact still running.
pub fn parent_alive(pid: u32) -> bool {
    pid != 0 && process::state(pid) != process::State::Gone
}

/// Long-running task: poll `pid` until it no longer exists, then return.
/// The caller is expected to terminate the process at that point — this
/// function itself does not call `process::exit` so it stays testable.
pub async fn wait_for_parent_exit(pid: u32, interval: Duration) {
    if pid == 0 {
        return;
    }
    loop {
        if !parent_alive(pid) {
            return;
        }
        tokio::time::sleep(interval).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn own_pid_is_alive() {
        assert!(parent_alive(std::process::id()));
    }

    #[test]
    fn pid_zero_is_dead() {
        // Treated as "not a valid target" on every platform we support.
        assert!(!parent_alive(0));
    }

    #[test]
    fn obviously_missing_pid_is_dead() {
        // A PID that almost certainly doesn't exist on a freshly booted
        // host. Windows reuses PIDs aggressively, so we pick something
        // way out of the usual range; if this ever flakes we can swap to
        // spawning a child and reaping it.
        assert!(!parent_alive(0x7FFF_FFF0));
    }

    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn watcher_returns_immediately_for_dead_pid() {
        // start_paused keeps tokio time deterministic — if the watcher
        // wrongly slept here, the test would hang because nothing advances
        // time, surfacing the regression rather than passing by accident.
        wait_for_parent_exit(0, Duration::from_secs(60)).await;
    }
}
