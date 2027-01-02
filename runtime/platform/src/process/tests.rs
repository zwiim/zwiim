//! What every adapter must do. The child is this test binary, running one of
//! the ignored tests below, so no shell is needed.

use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use super::*;

const PID_FILE: &str = "ZWIIM_TEST_PID_FILE";

fn this_binary(test: &str, pid_file: &Path) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args(["--ignored", "--exact", &format!("process::tests::{test}")])
        .env(PID_FILE, pid_file)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

#[test]
#[ignore = "a child of the tests below"]
fn sleeps() {
    std::thread::sleep(Duration::from_secs(60));
}

#[test]
#[ignore = "a child of the tests below"]
fn starts_a_child_and_waits() {
    let pid_file = std::env::var_os(PID_FILE).unwrap();
    let pid_file = Path::new(&pid_file);
    // Joins the tree only once `Tree::of` has had time to run.
    std::thread::sleep(Duration::from_millis(500));
    let mut child = this_binary("sleeps", pid_file).spawn().unwrap();
    let partial = pid_file.with_extension("part");
    std::fs::write(&partial, child.id().to_string()).unwrap();
    std::fs::rename(&partial, pid_file).unwrap();
    child.wait().unwrap();
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "not within 20s: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A child in a tree of its own, and the id of the child it started.
fn family(dir: &Path) -> (Child, Tree, u32) {
    let pid_file = dir.join("pid");
    let mut command = this_binary("starts_a_child_and_waits", &pid_file);
    Tree::prepare(&mut command);
    let child = command.spawn().unwrap();
    let tree = Tree::of(Some(child.id()));
    until("the grandchild started", || pid_file.exists());
    let grandchild = std::fs::read_to_string(&pid_file).unwrap().parse().unwrap();
    assert_eq!(state(grandchild), State::Running);
    (child, tree, grandchild)
}

#[test]
fn a_process_is_running_until_it_has_ended() {
    assert_eq!(state(std::process::id()), State::Running);
    assert_eq!(state(0), State::Unknown);
    assert_eq!(state(u32::MAX - 3), State::Gone);
    let dir = tempfile::tempdir().unwrap();
    let mut child = this_binary("sleeps", &dir.path().join("pid"))
        .spawn()
        .unwrap();
    assert_eq!(state(child.id()), State::Running);
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(state(child.id()), State::Gone);
}

#[test]
fn dropping_a_tree_ends_the_child_and_what_it_started() {
    let dir = tempfile::tempdir().unwrap();
    let (mut child, tree, grandchild) = family(dir.path());
    drop(tree);
    child.wait().unwrap();
    until("the grandchild ended", || state(grandchild) == State::Gone);
}

#[test]
fn a_released_tree_lives_on() {
    let dir = tempfile::tempdir().unwrap();
    let (mut child, tree, grandchild) = family(dir.path());
    tree.release();
    std::thread::sleep(Duration::from_millis(300));
    assert!(child.try_wait().unwrap().is_none());
    assert_eq!(state(grandchild), State::Running);
    drop(Tree::of(Some(child.id())));
    child.wait().unwrap();
    // On Windows the grandchild is in the released tree, not in the new one.
    #[cfg(windows)]
    let _ = Command::new("taskkill")
        .args(["/F", "/PID", &grandchild.to_string()])
        .output();
    until("the grandchild ended", || state(grandchild) == State::Gone);
}

#[test]
fn a_child_that_is_gone_is_an_empty_tree() {
    drop(Tree::of(None));
    Tree::of(None).release();
}

#[test]
fn a_hidden_or_detached_child_runs() {
    let dir = tempfile::tempdir().unwrap();
    for start in [hide_window, detach] {
        let mut command = this_binary("no_such_test", &dir.path().join("pid"));
        start(&mut command);
        assert!(command.status().unwrap().success());
    }
}
