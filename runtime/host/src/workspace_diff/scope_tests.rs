//! Zwiim-owned tests of `git.diff`'s scopes, renames, whitespace, whole
//! files and images.

use super::*;
use crate::db::test_helpers::{fresh_in_memory_db, seed_folder};
use crate::web::event_bridge::EventEmitter;

fn git(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@example.com")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@example.com")
        .output()
        .expect("spawn git");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn commit(dir: &Path, message: &str) -> String {
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", message]);
    git(dir, &["rev-parse", "HEAD"])
}

/// A root workspace on a fresh repository with one commit of `files`.
async fn root_with(files: &[(&str, &[u8])]) -> (tempfile::TempDir, folder::Model) {
    let db = fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    for (path, body) in files {
        std::fs::write(repo.join(path), body).unwrap();
    }
    commit(&repo, "base");
    let id = seed_folder(&db, repo.to_str().unwrap()).await;
    let wid = crate::workspace::workspace_id_of(&db.conn, id)
        .await
        .unwrap()
        .unwrap();
    let row = crate::workspace::resolve(&db.conn, &wid).await.unwrap();
    (dir, row)
}

fn opts(scope: DiffScope) -> DiffOptions {
    DiffOptions {
        scope,
        ..DiffOptions::default()
    }
}

fn paths(d: &WorkspaceDiff) -> Vec<&str> {
    d.files.iter().map(|f| f.path.as_str()).collect()
}

fn numbered(n: usize) -> String {
    (1..=n).map(|i| format!("line {i}\n")).collect()
}

#[tokio::test]
async fn uncommitted_scope_leaves_out_what_the_branch_committed() {
    let db = fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    std::fs::write(repo.join("edit.txt"), "a\n").unwrap();
    commit(&repo, "base");
    let id = seed_folder(&db, repo.to_str().unwrap()).await;
    let root_wid = crate::workspace::workspace_id_of(&db.conn, id)
        .await
        .unwrap()
        .unwrap();
    let wt = crate::workspace::create_worktree(
        &db,
        &EventEmitter::Noop,
        &dir.path().join("worktrees"),
        &root_wid,
        None,
        None,
    )
    .await
    .unwrap();
    let wt = crate::workspace::resolve(&db.conn, &wt.workspace_id)
        .await
        .unwrap();
    let w = Path::new(&wt.path);
    std::fs::write(w.join("committed.txt"), "c\n").unwrap();
    let head = commit(w, "work");
    std::fs::write(w.join("edit.txt"), "b\n").unwrap();
    std::fs::write(w.join("new.txt"), "n\n").unwrap();

    let all = diff_with(&wt, None, &opts(DiffScope::Base)).await.unwrap();
    assert_eq!(paths(&all), ["committed.txt", "edit.txt", "new.txt"]);
    let unc = diff_with(&wt, None, &opts(DiffScope::Uncommitted))
        .await
        .unwrap();
    assert_eq!(paths(&unc), ["edit.txt", "new.txt"]);
    assert_eq!(unc.base_commit.as_deref(), Some(head.as_str()));
    assert!(unc.commit.is_none());
    // A file the branch committed has no uncommitted changes.
    let err = diff_with(&wt, Some("committed.txt"), &opts(DiffScope::Uncommitted))
        .await
        .unwrap_err();
    assert!(matches!(err.code, crate::app_error::AppErrorCode::NotFound));
}

#[tokio::test]
async fn last_commit_scope_shows_the_newest_commit_only() {
    let (_dir, row) = root_with(&[("a.txt", b"one\n")]).await;
    let r = Path::new(&row.path);
    let first = git(r, &["rev-parse", "HEAD"]);
    // The first commit has no parent: everything in it is added.
    let d = diff_with(&row, None, &opts(DiffScope::LastCommit))
        .await
        .unwrap();
    assert_eq!(paths(&d), ["a.txt"]);
    assert_eq!(d.base_commit, None);
    assert_eq!(d.files[0].change, ChangeKind::Added);

    std::fs::write(r.join("a.txt"), "one\ntwo\n").unwrap();
    std::fs::write(r.join("b.txt"), "b\n").unwrap();
    let head = commit(r, "Add two");
    // Uncommitted work is not part of the last commit.
    std::fs::write(r.join("a.txt"), "dirty\n").unwrap();
    std::fs::write(r.join("untracked.txt"), "u\n").unwrap();

    let d = diff_with(&row, None, &opts(DiffScope::LastCommit))
        .await
        .unwrap();
    assert_eq!(paths(&d), ["a.txt", "b.txt"]);
    assert_eq!(d.base_commit.as_deref(), Some(first.as_str()));
    assert_eq!(
        d.commit,
        Some(DiffCommit {
            sha: head,
            subject: "Add two".into()
        })
    );
    let a = &d.files[0];
    assert_eq!((a.additions, a.deletions), (Some(1), Some(0)));
    let one = diff_with(&row, Some("a.txt"), &opts(DiffScope::LastCommit))
        .await
        .unwrap();
    let patch = one.patch.flatten().unwrap();
    assert!(
        patch.contains("+two") && !patch.contains("dirty"),
        "{patch}"
    );
}

#[tokio::test]
async fn last_commit_scope_before_any_commit_is_empty() {
    let db = fresh_in_memory_db().await;
    let dir = tempfile::tempdir().unwrap();
    git(dir.path(), &["init", "-q", "-b", "main"]);
    std::fs::write(dir.path().join("a.txt"), "a\n").unwrap();
    let id = seed_folder(&db, dir.path().to_str().unwrap()).await;
    let wid = crate::workspace::workspace_id_of(&db.conn, id)
        .await
        .unwrap()
        .unwrap();
    let row = crate::workspace::resolve(&db.conn, &wid).await.unwrap();
    let d = diff_with(&row, None, &opts(DiffScope::LastCommit))
        .await
        .unwrap();
    assert!(d.files.is_empty() && d.commit.is_none() && d.base_commit.is_none());
    // The other scopes still show the untracked file.
    let d = diff_with(&row, None, &opts(DiffScope::Uncommitted))
        .await
        .unwrap();
    assert_eq!(paths(&d), ["a.txt"]);
}

#[tokio::test]
async fn renames_show_once_with_the_old_path_only_when_asked() {
    let body = numbered(20);
    let (_dir, row) = root_with(&[("old.txt", body.as_bytes())]).await;
    let r = Path::new(&row.path);
    git(r, &["mv", "old.txt", "new.txt"]);
    std::fs::write(r.join("new.txt"), body.replace("line 5\n", "line five\n")).unwrap();

    // As before: a removal and an addition.
    let plain = diff_with(&row, None, &opts(DiffScope::Uncommitted))
        .await
        .unwrap();
    assert_eq!(paths(&plain), ["new.txt", "old.txt"]);
    assert!(plain.files.iter().all(|f| f.old_path.is_none()));

    let o = DiffOptions {
        renames: true,
        ..opts(DiffScope::Uncommitted)
    };
    let d = diff_with(&row, None, &o).await.unwrap();
    assert_eq!(paths(&d), ["new.txt"]);
    let f = &d.files[0];
    assert_eq!(f.change, ChangeKind::Renamed);
    assert_eq!(f.old_path.as_deref(), Some("old.txt"));
    assert_eq!((f.additions, f.deletions), (Some(1), Some(1)));
    let one = diff_with(&row, Some("new.txt"), &o).await.unwrap();
    let patch = one.patch.flatten().unwrap();
    assert!(
        patch.contains("rename from old.txt") && patch.contains("+line five"),
        "{patch}"
    );
    // Committed, the rename shows in the last commit too.
    commit(r, "move");
    let d = diff_with(
        &row,
        None,
        &DiffOptions {
            renames: true,
            ..opts(DiffScope::LastCommit)
        },
    )
    .await
    .unwrap();
    assert_eq!(d.files[0].old_path.as_deref(), Some("old.txt"));
}

#[tokio::test]
async fn ignore_whitespace_leaves_out_whitespace_changes() {
    let (_dir, row) = root_with(&[("ws.txt", b"a\nb\n"), ("mixed.txt", b"x\ny\n")]).await;
    let r = Path::new(&row.path);
    std::fs::write(r.join("ws.txt"), "a  \n  b\n").unwrap();
    std::fs::write(r.join("mixed.txt"), "x \nY\n").unwrap();
    let o = DiffOptions {
        ignore_whitespace: true,
        ..opts(DiffScope::Uncommitted)
    };
    let d = diff_with(&row, None, &o).await.unwrap();
    let ws = d.files.iter().find(|f| f.path == "ws.txt").unwrap();
    // Still listed, with nothing left to show; never mistaken for binary.
    assert_eq!(
        (ws.additions, ws.deletions, ws.binary),
        (Some(0), Some(0), false)
    );
    let mixed = d.files.iter().find(|f| f.path == "mixed.txt").unwrap();
    assert_eq!((mixed.additions, mixed.deletions), (Some(1), Some(1)));
    let patch = diff_with(&row, Some("mixed.txt"), &o)
        .await
        .unwrap()
        .patch
        .flatten()
        .unwrap();
    assert!(patch.contains("-y\n+Y") && !patch.contains("-x"), "{patch}");
    // Without it, both lines of each count.
    let d = diff_with(&row, None, &opts(DiffScope::Uncommitted))
        .await
        .unwrap();
    assert_eq!(d.files[1].additions, Some(2));
}

#[tokio::test]
async fn whole_file_patches_hold_every_line_unless_too_large() {
    let long = "y".repeat(200);
    let big: String = (0..3000).map(|i| format!("{i} {long}\n")).collect();
    let (_dir, row) = root_with(&[
        ("a.txt", numbered(30).as_bytes()),
        ("big.txt", big.as_bytes()),
    ])
    .await;
    let r = Path::new(&row.path);
    std::fs::write(
        r.join("a.txt"),
        numbered(30).replace("line 15\n", "fifteen\n"),
    )
    .unwrap();
    std::fs::write(r.join("big.txt"), big.replacen("0 ", "zero ", 1)).unwrap();
    let o = DiffOptions {
        whole_file: true,
        ..opts(DiffScope::Uncommitted)
    };

    let d = diff_with(&row, Some("a.txt"), &o).await.unwrap();
    assert!(d.whole_file);
    let patch = d.patch.flatten().unwrap();
    assert!(
        patch.contains(" line 1\n") && patch.contains(" line 30\n"),
        "{patch}"
    );
    let plain = diff_with(&row, Some("a.txt"), &opts(DiffScope::Uncommitted))
        .await
        .unwrap();
    assert!(!plain.whole_file);
    assert!(!plain.patch.clone().flatten().unwrap().contains(" line 1\n"));

    // The whole of big.txt is over the cap: it comes with the usual context.
    let d = diff_with(&row, Some("big.txt"), &o).await.unwrap();
    assert!(!d.whole_file && !d.files[0].too_large);
    assert!(d.patch.flatten().unwrap().contains("+zero"));
    // Plain diffs never carry the flag.
    let json = serde_json::to_value(&plain).unwrap();
    assert!(json.get("whole_file").is_none() && json.get("images").is_none());
}

const PNG_A: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDRa";
const PNG_B: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDRbb";
const PNG_C: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDRccc";

fn b64(b: &[u8]) -> Option<String> {
    Some(STANDARD.encode(b))
}

#[tokio::test]
async fn images_come_with_their_bytes_before_and_after() {
    let (_dir, row) = root_with(&[
        ("changed.png", PNG_A),
        ("gone.png", PNG_A),
        ("moved.png", PNG_C),
        ("note.txt", b"n\n"),
    ])
    .await;
    let r = Path::new(&row.path);
    std::fs::write(r.join("changed.png"), PNG_B).unwrap();
    std::fs::remove_file(r.join("gone.png")).unwrap();
    std::fs::write(r.join("added.png"), PNG_B).unwrap();
    git(r, &["mv", "moved.png", "renamed.png"]);
    std::fs::write(r.join("note.txt"), "m\n").unwrap();
    let o = DiffOptions {
        images: true,
        renames: true,
        ..opts(DiffScope::Uncommitted)
    };
    let images = |path: &'static str| {
        let row = row.clone();
        let o = o.clone();
        async move { diff_with(&row, Some(path), &o).await.unwrap().images }
    };

    let changed = images("changed.png").await.unwrap();
    assert_eq!((changed.before, changed.after), (b64(PNG_A), b64(PNG_B)));
    let added = images("added.png").await.unwrap();
    assert_eq!((added.before, added.after), (None, b64(PNG_B)));
    let gone = images("gone.png").await.unwrap();
    assert_eq!((gone.before, gone.after), (b64(PNG_A), None));
    let moved = images("renamed.png").await.unwrap();
    assert_eq!((moved.before, moved.after), (b64(PNG_C), b64(PNG_C)));
    // Not an image, or not asked: none.
    assert!(images("note.txt").await.is_none());
    let plain = diff_with(&row, Some("changed.png"), &opts(DiffScope::Uncommitted))
        .await
        .unwrap();
    assert!(plain.images.is_none());

    // The last commit's after side is the commit's, not the working tree's.
    commit(r, "images");
    std::fs::write(r.join("changed.png"), PNG_A).unwrap();
    let last = diff_with(
        &row,
        Some("changed.png"),
        &DiffOptions {
            images: true,
            ..opts(DiffScope::LastCommit)
        },
    )
    .await
    .unwrap()
    .images
    .unwrap();
    assert_eq!((last.before, last.after), (b64(PNG_A), b64(PNG_B)));
}

#[cfg(unix)]
#[tokio::test]
async fn an_image_link_is_never_followed() {
    let (dir, row) = root_with(&[("x.txt", b"x\n")]).await;
    let secret = dir.path().join("secret.png");
    std::fs::write(&secret, PNG_A).unwrap();
    std::os::unix::fs::symlink(&secret, Path::new(&row.path).join("link.png")).unwrap();
    let d = diff_with(
        &row,
        Some("link.png"),
        &DiffOptions {
            images: true,
            ..opts(DiffScope::Uncommitted)
        },
    )
    .await
    .unwrap();
    assert_eq!(
        d.images,
        Some(DiffImages {
            before: None,
            after: None
        })
    );
}
