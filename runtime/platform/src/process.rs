//! Processes: whether one exists, starting one out of sight, and ending one
//! with everything it started.

use std::process::Command;

#[cfg(unix)]
#[path = "process/unix.rs"]
mod adapter;
#[cfg(windows)]
#[path = "process/windows.rs"]
mod adapter;

/// What is known about a process id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// It exists, whoever owns it.
    Running,
    /// No process has this id.
    Gone,
    /// The system would not say. Never a reason to delete or kill anything.
    Unknown,
}

/// Whether process `pid` exists. Ids are reused: "running" may be another
/// program than the one that had this id before.
pub fn state(pid: u32) -> State {
    match pid {
        0 => State::Unknown,
        pid => adapter::state(pid),
    }
}

/// Start `command` without a console window of its own. Only Windows opens one.
pub fn hide_window(command: &mut Command) {
    adapter::hide_window(command);
}

/// Start `command` so that it outlives this process and the terminal or
/// console this process runs in, without a window.
pub fn detach(command: &mut Command) {
    adapter::detach(command);
}

/// A child and everything it starts, ended together when this is dropped.
///
/// Call [`Tree::prepare`] before the child is spawned and [`Tree::of`] right
/// after. On Windows, what the child manages to start between the two is not
/// part of the tree.
#[derive(Debug)]
pub struct Tree(Option<adapter::Tree>);

impl Tree {
    /// Have `command` start the root of a tree.
    pub fn prepare(command: &mut Command) {
        adapter::Tree::prepare(command);
    }

    /// The tree of the child `pid`, which has not been waited for yet. `None`,
    /// a child that is gone already, is an empty tree.
    pub fn of(pid: Option<u32>) -> Self {
        Self(pid.and_then(adapter::Tree::of))
    }

    /// Let the processes of this tree live on.
    pub fn release(mut self) {
        if let Some(tree) = self.0.take() {
            tree.release();
        }
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        if let Some(tree) = self.0.take() {
            tree.kill();
        }
    }
}

#[cfg(test)]
#[path = "process/tests.rs"]
mod tests;
