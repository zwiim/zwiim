//! What every adapter must do.

use std::path::Path;

use super::*;

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn a_private_write_makes_and_replaces_a_file_and_leaves_nothing_else() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("keys.json");
    write_private(&path, b"first").unwrap();
    write_private(&path, b"second").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"second");
    assert_eq!(names(dir.path()), ["keys.json"]);
}

#[test]
fn a_private_write_that_fails_cleans_up() {
    let dir = tempfile::tempdir().unwrap();
    // A folder with something in it cannot be replaced by a file.
    let taken = dir.path().join("taken");
    std::fs::create_dir(&taken).unwrap();
    std::fs::write(taken.join("inside"), "x").unwrap();
    assert!(write_private(&taken, b"bytes").is_err());
    assert_eq!(names(dir.path()), ["taken"]);
}

#[test]
fn writes_at_the_same_time_each_land_whole() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("keys.json");
    std::thread::scope(|scope| {
        for n in 0..8u8 {
            let path = &path;
            scope.spawn(move || write_private(path, &[n; 4096]).unwrap());
        }
    });
    let bytes = std::fs::read(&path).unwrap();
    assert_eq!(bytes.len(), 4096);
    assert!(bytes.iter().all(|b| *b == bytes[0]));
    assert_eq!(names(dir.path()), ["keys.json"]);
}

#[test]
fn a_file_just_written_can_be_flushed_by_path() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("copy.db");
    std::fs::write(&path, "x").unwrap();
    flush(&path).unwrap();
    flush_dir(dir.path()).unwrap();
}

#[cfg(unix)]
#[test]
fn private_means_the_owner_alone() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    let dir = tempfile::tempdir().unwrap();

    // Open to others before; closed after.
    let path = dir.path().join("keys.json");
    std::fs::write(&path, "old").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    write_private(&path, b"new").unwrap();
    assert_eq!(mode(&path), 0o600);

    let folder = dir.path().join("a/b");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();
    create_private_dir(&folder).unwrap();
    assert_eq!(mode(&folder), 0o700);
}

/// Another program holds the file for a moment, as a virus scanner does.
#[cfg(windows)]
#[test]
fn a_file_held_for_a_moment_is_replaced_once_it_is_let_go() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let (from, to) = (dir.path().join("new"), dir.path().join("old"));
    std::fs::write(&from, "new").unwrap();
    std::fs::write(&to, "old").unwrap();
    let held = OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&to)
        .unwrap();
    let letting_go = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(100));
        drop(held);
    });
    replace(&from, &to).unwrap();
    letting_go.join().unwrap();
    assert_eq!(std::fs::read(&to).unwrap(), b"new");
}
