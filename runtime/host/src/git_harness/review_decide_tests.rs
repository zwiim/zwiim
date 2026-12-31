//! Keeping, undoing and putting back, against real temporary repositories.

use std::path::Path;

use super::checkpoint_tests::{git, repo, write};
use super::review;
use super::review_decide::{
    decide, detail, list, put_back, Decided, Decision, ReviewChange, ReviewError, Target,
};
use crate::workspace_diff::ChangeKind;

const W: &str = "w1";

/// 30 lines, those named written over.
fn lines(changed: &[(usize, &str)]) -> String {
    (1..=30)
        .map(|n| match changed.iter().find(|(at, _)| *at == n) {
            Some((_, text)) => format!("{text}\n"),
            None => format!("line {n}\n"),
        })
        .collect()
}

fn read(root: &Path, path: &str) -> String {
    std::fs::read_to_string(root.join(path)).unwrap()
}

/// An agent's turn that does `work`.
async fn turn(root: &Path, work: impl FnOnce()) {
    review::start(root, W, None).await.unwrap();
    work();
    review::end(root, W, None).await.unwrap();
}

/// `(path, changes)` of what is to review.
async fn left(root: &Path) -> Vec<(String, usize)> {
    let files = list(root, W, None).await.unwrap().files;
    files
        .into_iter()
        .map(|f| (f.file.path, f.changes))
        .collect()
}

fn all() -> Target {
    Target::default()
}
fn file(path: &str) -> Target {
    Target {
        file: Some(path.into()),
        ..Target::default()
    }
}
/// The `n`th change of `path`, as the person sees it now.
async fn nth(root: &Path, path: &str, n: usize) -> Target {
    let d = detail(root, W, None, path).await.unwrap();
    Target {
        file: Some(path.into()),
        change: Some(d.changes[n]),
        seen: Some((d.kept_id, d.now_id)),
        ..Target::default()
    }
}
async fn keep(root: &Path, t: Target) -> Result<Decided, ReviewError> {
    decide(root, W, None, &t, Decision::Keep).await
}
async fn undo(root: &Path, t: Target) -> Result<Decided, ReviewError> {
    decide(root, W, None, &t, Decision::Undo).await
}
fn moved<T: std::fmt::Debug>(r: Result<T, ReviewError>) {
    assert!(matches!(r, Err(ReviewError::Moved)), "{r:?}");
}

#[tokio::test]
async fn keeping_one_change_leaves_the_others() {
    let (_t, root) = repo();
    write(&root, "a.txt", &lines(&[]));
    let after = lines(&[(2, "A"), (15, "B\nB2"), (28, "C")]);
    turn(&root, || write(&root, "a.txt", &after)).await;
    let d = detail(&root, W, None, "a.txt").await.unwrap();
    let change = |old, new| ReviewChange { old, new };
    assert_eq!(
        d.changes,
        [
            change([2, 1], [2, 1]),
            change([15, 1], [15, 2]),
            change([28, 1], [29, 1])
        ]
    );
    assert!(d.patch.unwrap().contains("\n line 9\n"));
    keep(&root, nth(&root, "a.txt", 1).await).await.unwrap();
    assert_eq!(left(&root).await, [("a.txt".into(), 2)]);
    assert_eq!(read(&root, "a.txt"), after);
    keep(&root, nth(&root, "a.txt", 0).await).await.unwrap();
    keep(&root, nth(&root, "a.txt", 0).await).await.unwrap();
    assert!(left(&root).await.is_empty());
    moved(keep(&root, file("a.txt")).await);
}

#[tokio::test]
async fn undoing_one_change_leaves_the_others_and_the_persons_lines() {
    let (_t, root) = repo();
    write(&root, "a.txt", &lines(&[]));
    turn(&root, || {
        write(&root, "a.txt", &lines(&[(2, "A"), (28, "C")]))
    })
    .await;
    write(&root, "a.txt", &lines(&[(2, "A"), (15, "mine"), (28, "C")]));
    undo(&root, nth(&root, "a.txt", 0).await).await.unwrap();
    assert_eq!(read(&root, "a.txt"), lines(&[(15, "mine"), (28, "C")]));
    assert_eq!(left(&root).await, [("a.txt".into(), 1)]);
    undo(&root, file("a.txt")).await.unwrap();
    assert_eq!(read(&root, "a.txt"), lines(&[(15, "mine")]));
    assert!(left(&root).await.is_empty());
    // The next turn starts from there.
    turn(&root, || {}).await;
    assert!(left(&root).await.is_empty());
}

#[tokio::test]
async fn a_change_that_moved_is_refused_and_nothing_is_written() {
    let (_t, root) = repo();
    write(&root, "a.txt", &lines(&[]));
    review::start(&root, W, None).await.unwrap();
    write(&root, "a.txt", &lines(&[(2, "A")]));
    let seen = nth(&root, "a.txt", 0).await;
    let again = lines(&[(2, "A again")]);
    write(&root, "a.txt", &again);
    moved(undo(&root, seen.clone()).await);
    moved(keep(&root, seen).await);
    let mut made_up = nth(&root, "a.txt", 0).await;
    made_up.change = Some(ReviewChange {
        old: [1, 9],
        new: [1, 1],
    });
    moved(undo(&root, made_up).await);
    for path in ["../out.txt", ".git/config", "/etc/hosts", "nothing.txt", ""] {
        moved(undo(&root, file(path)).await);
    }
    assert_eq!(read(&root, "a.txt"), again);
    assert_eq!(left(&root).await, [("a.txt".into(), 1)]);
}

#[cfg(unix)]
#[tokio::test]
async fn whole_files_of_every_kind_go_back() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o111;
    let (_t, root) = repo();
    write(&root, "gone.txt", "gone\n");
    write(&root, "dir/moved.txt", "moved\n");
    write(&root, "run.sh", "#!/bin/sh\n");
    write(&root, "empty.txt", "");
    std::fs::write(root.join("bin.dat"), [0, 159, 146, 150]).unwrap();
    symlink("a.txt", root.join("link")).unwrap();
    let work = || {
        std::fs::remove_file(root.join("gone.txt")).unwrap();
        std::fs::rename(root.join("dir/moved.txt"), root.join("moved.txt")).unwrap();
        std::fs::remove_dir(root.join("dir")).unwrap();
        std::fs::set_permissions(root.join("run.sh"), std::fs::Permissions::from_mode(0o755))
            .unwrap();
        std::fs::write(root.join("bin.dat"), [0, 1, 2]).unwrap();
        std::fs::remove_file(root.join("link")).unwrap();
        symlink("run.sh", root.join("link")).unwrap();
        std::fs::remove_file(root.join("empty.txt")).unwrap();
        write(&root, "new/deep/file.txt", "new\n");
    };
    turn(&root, work).await;
    let files = list(&root, W, None).await.unwrap().files;
    let of = |p: &str| files.iter().find(|f| f.file.path == p).unwrap();
    assert_eq!(files.len(), 8);
    assert_eq!(of("gone.txt").file.change, ChangeKind::Deleted);
    assert_eq!(of("moved.txt").file.change, ChangeKind::Added);
    assert!(of("bin.dat").file.binary);
    assert_eq!(of("run.sh").changes, 0);
    assert_eq!(detail(&root, W, None, "bin.dat").await.unwrap().patch, None);

    let done = undo(&root, all()).await.unwrap();
    assert!(done.left.is_empty());
    assert!(left(&root).await.is_empty());
    assert_eq!(read(&root, "gone.txt"), "gone\n");
    assert_eq!(read(&root, "dir/moved.txt"), "moved\n");
    assert_eq!(mode(&root.join("run.sh")), 0);
    assert_eq!(
        std::fs::read(root.join("bin.dat")).unwrap(),
        [0, 159, 146, 150]
    );
    assert_eq!(
        std::fs::read_link(root.join("link")).unwrap(),
        Path::new("a.txt")
    );
    assert_eq!(read(&root, "empty.txt"), "");
    assert!(!root.join("new").exists() && !root.join("moved.txt").exists());

    put_back(&root, W, None, &done.put_back).await.unwrap();
    assert_eq!(left(&root).await.len(), 8);
    assert_eq!(read(&root, "new/deep/file.txt"), "new\n");
    assert!(!root.join("dir").exists());
    keep(&root, all()).await.unwrap();
    assert!(left(&root).await.is_empty());
}

#[tokio::test]
async fn line_endings_and_a_missing_last_newline_come_back_as_they_were() {
    let (_t, root) = repo();
    let before = "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix";
    write(&root, "crlf.txt", before);
    turn(&root, || {
        write(
            &root,
            "crlf.txt",
            "ONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\n",
        )
    })
    .await;
    undo(&root, nth(&root, "crlf.txt", 1).await).await.unwrap();
    assert_eq!(read(&root, "crlf.txt"), before.replace("one", "ONE"));
    undo(&root, nth(&root, "crlf.txt", 0).await).await.unwrap();
    assert_eq!(read(&root, "crlf.txt"), before);
}

#[tokio::test]
async fn windows_line_endings_that_git_stores_as_unix_ones_stay_on_disk() {
    let (_t, root) = repo();
    write(&root, ".gitattributes", "* text=auto\n");
    let before = "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix";
    write(&root, "crlf.txt", before);
    let after = "ONE\r\ntwo\r\nthree\r\nfour\r\nSIX\r\n7\r\n";
    turn(&root, || write(&root, "crlf.txt", after)).await;
    let done = undo(&root, nth(&root, "crlf.txt", 0).await).await.unwrap();
    assert!(done.left.is_empty());
    assert_eq!(read(&root, "crlf.txt"), after.replace("ONE", "one"));
    put_back(&root, W, None, &done.put_back).await.unwrap();
    assert_eq!(read(&root, "crlf.txt"), after);
    undo(&root, file("crlf.txt")).await.unwrap();
    assert_eq!(read(&root, "crlf.txt"), before);
    assert!(left(&root).await.is_empty());
}

#[tokio::test]
async fn a_file_of_both_line_endings_keeps_those_of_the_lines_left_alone() {
    let (_t, root) = repo();
    write(&root, ".gitattributes", "* text=auto\n");
    write(&root, "both.txt", "one\ntwo\r\nthree\r\nfour\r\nfive\n");
    turn(&root, || {
        write(&root, "both.txt", "one\ntwo\r\nTHREE\r\nfour\r\nfive\n")
    })
    .await;
    undo(&root, nth(&root, "both.txt", 0).await).await.unwrap();
    assert_eq!(
        read(&root, "both.txt"),
        "one\ntwo\r\nthree\r\nfour\r\nfive\n"
    );
}

#[tokio::test]
async fn lines_left_alone_between_two_changes_keep_their_endings_too() {
    let (_t, root) = repo();
    write(&root, ".gitattributes", "* text=auto\n");
    let before = "one\r\ntwo\r\nthree\nfour\r\nfive\r\n";
    write(&root, "both.txt", before);
    turn(&root, || {
        write(
            &root,
            "both.txt",
            &before.replace("one", "ONE").replace("five", "FIVE"),
        )
    })
    .await;
    undo(&root, file("both.txt")).await.unwrap();
    assert_eq!(read(&root, "both.txt"), before);
}

#[tokio::test]
async fn unix_line_endings_stay_where_git_would_write_windows_ones() {
    for (key, value) in [("core.autocrlf", "true"), ("core.eol", "crlf")] {
        let (_t, root) = repo();
        git(&root, &["config", key, value]);
        write(
            &root,
            ".gitattributes",
            if key == "core.eol" {
                "* text=auto\n"
            } else {
                ""
            },
        );
        write(&root, "unix.txt", &lines(&[]));
        write(&root, "both.txt", "one\ntwo\r\nthree\n");
        turn(&root, || {
            write(&root, "unix.txt", &lines(&[(2, "A"), (28, "C")]));
            write(&root, "both.txt", "one\ntwo\r\nTHREE\n");
        })
        .await;
        undo(&root, nth(&root, "unix.txt", 0).await).await.unwrap();
        assert_eq!(read(&root, "unix.txt"), lines(&[(28, "C")]), "{key}");
        undo(&root, file("both.txt")).await.unwrap();
        assert!(
            read(&root, "both.txt").starts_with("one\ntwo\r\nthree"),
            "{key}"
        );
        assert_eq!(left(&root).await, [("unix.txt".into(), 1)], "{key}");
    }
}

#[tokio::test]
async fn a_binary_file_written_over_with_windows_text_comes_back_byte_for_byte() {
    let (_t, root) = repo();
    write(&root, ".gitattributes", "* text=auto\n");
    let before = b"A\0B\nC\n";
    std::fs::write(root.join("data"), before).unwrap();
    turn(&root, || write(&root, "data", "one\r\ntwo\r\n")).await;
    let done = undo(&root, file("data")).await.unwrap();
    assert!(done.left.is_empty());
    assert_eq!(std::fs::read(root.join("data")).unwrap(), before);
    put_back(&root, W, None, &done.put_back).await.unwrap();
    assert_eq!(left(&root).await.len(), 1);
}

#[tokio::test]
async fn line_endings_an_agent_changed_are_undone_where_git_tells_them_apart() {
    let (_t, root) = repo();
    write(&root, "a.txt", "one\ntwo\n");
    turn(&root, || write(&root, "a.txt", "one\r\ntwo\r\n")).await;
    undo(&root, file("a.txt")).await.unwrap();
    assert_eq!(read(&root, "a.txt"), "one\ntwo\n");
}

/// A file with the person's line in the agent's, which cannot be told apart.
async fn both_wrote_one_line(root: &Path) {
    write(root, "a.txt", &lines(&[]));
    turn(root, || write(root, "a.txt", &lines(&[(2, "A")]))).await;
    write(root, "a.txt", &lines(&[(2, "A and mine")]));
}

#[tokio::test]
async fn what_is_put_back_still_says_the_persons_lines_are_in_it() {
    for decision in [Decision::Keep, Decision::Undo] {
        let (_t, root) = repo();
        both_wrote_one_line(&root).await;
        let done = decide(&root, W, None, &file("a.txt"), decision)
            .await
            .unwrap();
        put_back(&root, W, None, &done.put_back).await.unwrap();
        assert!(
            list(&root, W, None).await.unwrap().files[0].yours,
            "{decision:?}"
        );
        assert!(
            detail(&root, W, None, "a.txt").await.unwrap().yours,
            "{decision:?}"
        );
        assert_eq!(read(&root, "a.txt"), lines(&[(2, "A and mine")]));
    }
}

#[tokio::test]
async fn bytes_that_are_not_utf8_survive_a_change_being_undone() {
    let (_t, root) = repo();
    let before = b"caf\xe9\n1\n2\n3\n4\nend\n".to_vec();
    std::fs::write(root.join("latin.txt"), &before).unwrap();
    let after = b"caf\xe9\n1\n2\n3\n4\nEND\n".to_vec();
    turn(&root, || {
        std::fs::write(root.join("latin.txt"), &after).unwrap()
    })
    .await;
    undo(&root, nth(&root, "latin.txt", 0).await).await.unwrap();
    assert_eq!(std::fs::read(root.join("latin.txt")).unwrap(), before);
}

#[tokio::test]
async fn a_new_file_undone_by_its_change_is_gone() {
    let (_t, root) = repo();
    turn(&root, || write(&root, "new.txt", "x\ny\n")).await;
    undo(&root, nth(&root, "new.txt", 0).await).await.unwrap();
    assert!(!root.join("new.txt").exists());
    assert!(left(&root).await.is_empty());
}

#[tokio::test]
async fn a_folder_in_the_way_is_never_removed() {
    let (_t, root) = repo();
    write(&root, "x", "a file\n");
    turn(&root, || {
        std::fs::remove_file(root.join("x")).unwrap();
        write(&root, "x/ignored.txt", "not known to Git\n");
        write(&root, "a.txt", "agent\n");
    })
    .await;
    let done = undo(&root, all()).await.unwrap();
    assert_eq!(done.left, ["x"]);
    assert_eq!(read(&root, "x/ignored.txt"), "not known to Git\n");
    assert_eq!(read(&root, "a.txt"), "one\n");
    assert_eq!(left(&root).await, [("x".into(), 1)]);
}

#[tokio::test]
async fn a_file_git_cannot_write_stays_and_the_rest_can_be_put_back() {
    let (_t, root) = repo();
    write(&root, ".gitattributes", "*.big filter=broken\n");
    write(&root, "x.big", "before\n");
    turn(&root, || {
        write(&root, "a.txt", "agent\n");
        write(&root, "x.big", "agent\n");
        write(&root, "z.txt", "agent\n");
    })
    .await;
    // As when Git LFS cannot reach its server.
    git(&root, &["config", "filter.broken.smudge", "false"]);
    git(&root, &["config", "filter.broken.clean", "cat"]);
    git(&root, &["config", "filter.broken.required", "true"]);
    let done = undo(&root, all()).await.unwrap();
    assert_eq!(done.left, ["x.big"]);
    assert_eq!(read(&root, "x.big"), "agent\n");
    assert_eq!(read(&root, "a.txt"), "one\n");
    assert!(!root.join("z.txt").exists());
    assert_eq!(left(&root).await.len(), 1);
    put_back(&root, W, None, &done.put_back).await.unwrap();
    assert_eq!(read(&root, "a.txt"), "agent\n");
    assert_eq!(read(&root, "z.txt"), "agent\n");
    assert_eq!(left(&root).await.len(), 3);
    assert!(undo(&root, file("x.big")).await.is_err());
    assert_eq!(read(&root, "x.big"), "agent\n");
}

#[tokio::test]
async fn a_file_where_a_folder_was_is_not_taken_for_one_under_it() {
    let (_t, root) = repo();
    write(&root, "dir/in.txt", "in\n");
    turn(&root, || {
        std::fs::remove_dir_all(root.join("dir")).unwrap();
        write(&root, "dir", "agent's file\n");
    })
    .await;
    assert!(undo(&root, file("dir/in.txt")).await.is_err());
    assert_eq!(read(&root, "dir"), "agent's file\n");
    // Both together have room.
    let done = undo(&root, all()).await.unwrap();
    assert!(done.left.is_empty());
    assert_eq!(read(&root, "dir/in.txt"), "in\n");
}

#[tokio::test]
async fn a_name_changed_only_in_case_is_decided_on_together() {
    let (_t, root) = repo();
    write(&root, "File.txt", "before\n");
    turn(&root, || {
        std::fs::remove_file(root.join("File.txt")).unwrap();
        write(&root, "file.txt", "agent\n");
        git(
            &root,
            &["rm", "-q", "--cached", "--ignore-unmatch", "File.txt"],
        );
        git(&root, &["add", "-f", "file.txt"]);
    })
    .await;
    if left(&root).await.len() == 2 {
        assert!(undo(&root, file("File.txt")).await.is_err());
        assert_eq!(read(&root, "file.txt"), "agent\n");
    }
    undo(&root, all()).await.unwrap();
    assert_eq!(read(&root, "File.txt"), "before\n");
}

#[tokio::test]
async fn everything_is_decided_on_only_as_it_was_seen() {
    let (_t, root) = repo();
    review::start(&root, W, None).await.unwrap();
    write(&root, "a.txt", "agent\n");
    let seen = || async { list(&root, W, None).await.unwrap().list_id };
    let id = seen().await;
    assert_eq!(id, seen().await);
    write(&root, "b.txt", "agent, since\n");
    let as_seen = |id: String| Target {
        list_id: Some(id),
        ..Target::default()
    };
    moved(keep(&root, as_seen(id)).await);
    assert_eq!(left(&root).await.len(), 2);
    keep(&root, as_seen(seen().await)).await.unwrap();
    assert!(left(&root).await.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn a_file_that_became_a_link_is_whole_and_others_keep_their_counts() {
    let (_t, root) = repo();
    write(&root, "b.txt", &lines(&[]));
    turn(&root, || {
        std::fs::remove_file(root.join("a.txt")).unwrap();
        std::os::unix::fs::symlink("b.txt", root.join("a.txt")).unwrap();
        write(&root, "b.txt", &lines(&[(3, "x"), (20, "y")]));
    })
    .await;
    assert_eq!(
        left(&root).await,
        [("a.txt".into(), 0), ("b.txt".into(), 2)]
    );
    undo(&root, file("a.txt")).await.unwrap();
    assert_eq!(read(&root, "a.txt"), "one\n");
}

#[tokio::test]
async fn a_rename_takes_what_is_to_review_with_it() {
    let (_t, root) = repo();
    write(&root, "dir/a.txt", &lines(&[]));
    let rename = |from: &'static str, to: &'static str| {
        let root = root.clone();
        async move {
            let before = review::before_rename(&root, W).await.unwrap().unwrap();
            std::fs::rename(root.join(from), root.join(to)).unwrap();
            review::renamed(&root, W, &before, from, to).await.unwrap();
        }
    };
    review::start(&root, W, None).await.unwrap();
    write(&root, "dir/a.txt", &lines(&[(3, "agent")]));
    write(&root, "dir/new.txt", "agent\n");
    rename("dir", "moved").await;
    let both = [
        ("moved/a.txt".to_string(), 1),
        ("moved/new.txt".to_string(), 1),
    ];
    assert_eq!(left(&root).await, both);
    review::end(&root, W, None).await.unwrap();
    // And between turns, with an edit of the person's before it.
    write(&root, "moved/a.txt", &lines(&[(3, "agent"), (20, "mine")]));
    rename("moved/a.txt", "moved/b.txt").await;
    assert_eq!(
        left(&root).await,
        [("moved/b.txt".into(), 1), ("moved/new.txt".into(), 1)]
    );
    undo(&root, all()).await.unwrap();
    assert_eq!(read(&root, "moved/b.txt"), lines(&[(20, "mine")]));
    assert!(!root.join("moved/new.txt").exists());
}

#[tokio::test]
async fn the_last_decision_is_put_back_once() {
    let (_t, root) = repo();
    write(&root, "a.txt", &lines(&[]));
    let after = lines(&[(2, "A"), (28, "C")]);
    turn(&root, || write(&root, "a.txt", &after)).await;
    let first = keep(&root, nth(&root, "a.txt", 0).await).await.unwrap();
    let second = undo(&root, nth(&root, "a.txt", 0).await).await.unwrap();
    moved(put_back(&root, W, None, &first.put_back).await);
    put_back(&root, W, None, &second.put_back).await.unwrap();
    assert_eq!(read(&root, "a.txt"), after);
    assert_eq!(left(&root).await, [("a.txt".into(), 1)]);
    moved(put_back(&root, W, None, &second.put_back).await);
    moved(put_back(&root, W, None, "").await);
    let kept = keep(&root, all()).await.unwrap();
    put_back(&root, W, None, &kept.put_back).await.unwrap();
    assert_eq!(left(&root).await, [("a.txt".into(), 1)]);
    // Written since: putting it back would take that away.
    let undone = undo(&root, all()).await.unwrap();
    write(&root, "a.txt", "mine\n");
    moved(put_back(&root, W, None, &undone.put_back).await);
    assert_eq!(read(&root, "a.txt"), "mine\n");
}

#[tokio::test]
async fn deciding_never_touches_head_or_the_index() {
    let (_t, root) = repo();
    write(&root, "a.txt", "staged\n");
    git(&root, &["add", "a.txt"]);
    let head = git(&root, &["rev-parse", "HEAD"]);
    let index = std::fs::read(root.join(".git/index")).unwrap();
    turn(&root, || write(&root, "a.txt", "agent\n")).await;
    let done = undo(&root, all()).await.unwrap();
    put_back(&root, W, None, &done.put_back).await.unwrap();
    keep(&root, all()).await.unwrap();
    assert_eq!(git(&root, &["rev-parse", "HEAD"]), head);
    assert_eq!(std::fs::read(root.join(".git/index")).unwrap(), index);
}

#[tokio::test]
async fn changes_are_counted_per_file() {
    let (_t, root) = repo();
    for path in ["b.txt", "c d.txt", "é.txt", "z/a.txt"] {
        write(&root, path, &lines(&[]));
    }
    turn(&root, || {
        write(
            &root,
            "b.txt",
            &lines(&[(1, "@@ -1 +1 @@"), (9, "diff --git a b"), (20, "x")]),
        );
        write(&root, "c d.txt", &lines(&[(1, "x")]));
        write(&root, "é.txt", &lines(&[(1, "x"), (9, "y")]));
        write(&root, "z/a.txt", &lines(&[(3, "x")]));
    })
    .await;
    assert_eq!(
        left(&root).await,
        [
            ("b.txt".into(), 3),
            ("c d.txt".into(), 1),
            ("z/a.txt".into(), 1),
            ("é.txt".into(), 2)
        ]
    );
}
