//! What is left to review, against real temporary repositories.

use std::path::Path;

use super::checkpoint::SkipReason;
use super::checkpoint_tests::{git, repo, write, zwiim_refs};
use super::review::{self, to_review};

const W: &str = "w1";

fn lines(changed: &[(usize, &str)]) -> String {
    (1..=30)
        .map(|n| match changed.iter().find(|(at, _)| *at == n) {
            Some((_, text)) => format!("{text}\n"),
            None => format!("line {n}\n"),
        })
        .collect()
}

async fn start(root: &Path) {
    review::start(root, W, None).await.unwrap();
}
async fn end(root: &Path) {
    review::end(root, W, None).await.unwrap();
}
async fn paths(root: &Path) -> Vec<String> {
    to_review(root, W, None)
        .await
        .into_iter()
        .map(|(p, _)| p)
        .collect()
}
/// `path` as last kept.
fn kept(root: &Path, path: &str) -> String {
    git(
        root,
        &["show", &format!("refs/zwiim/reviews/{W}/state:kept/{path}")],
    )
}

#[tokio::test]
async fn a_first_turn_keeps_the_worktree_as_it_was() {
    let (_t, root) = repo();
    write(&root, "mine.txt", "mine\n");
    start(&root).await;
    write(&root, "a.txt", "agent\n");
    write(&root, "new/b.txt", "agent\n");
    write(&root, "ignored.txt", "agent\n");
    assert_eq!(paths(&root).await, ["a.txt", "new/b.txt"]);
    end(&root).await;
    assert_eq!(paths(&root).await, ["a.txt", "new/b.txt"]);
}

#[tokio::test]
async fn what_the_person_changes_between_turns_is_kept() {
    let (_t, root) = repo();
    write(&root, "a.txt", &lines(&[]));
    start(&root).await;
    write(&root, "a.txt", &lines(&[(1, "agent")]));
    end(&root).await;
    write(&root, "a.txt", &lines(&[(1, "agent"), (20, "mine")]));
    write(&root, "mine.txt", "mine\n");
    assert_eq!(to_review(&root, W, None).await, [("a.txt".into(), false)]);
    start(&root).await;
    write(
        &root,
        "a.txt",
        &lines(&[(1, "agent"), (20, "mine"), (28, "agent")]),
    );
    end(&root).await;
    assert_eq!(paths(&root).await, ["a.txt"]);
    assert_eq!(kept(&root, "a.txt"), lines(&[(20, "mine")]).trim());
}

#[tokio::test]
async fn a_clash_leaves_kept_alone_and_marks_the_file() {
    let (_t, root) = repo();
    write(&root, "a.txt", &lines(&[]));
    start(&root).await;
    write(&root, "a.txt", &lines(&[(1, "agent")]));
    end(&root).await;
    write(&root, "a.txt", &lines(&[(1, "agent and mine")]));
    start(&root).await;
    end(&root).await;
    assert_eq!(to_review(&root, W, None).await, [("a.txt".into(), true)]);
    assert_eq!(kept(&root, "a.txt"), lines(&[]).trim());
    // Taken back by hand, there is nothing left of either.
    write(&root, "a.txt", &lines(&[]));
    assert!(paths(&root).await.is_empty());
}

#[tokio::test]
async fn a_write_through_the_host_during_a_turn_is_kept() {
    let (_t, root) = repo();
    write(&root, "a.txt", &lines(&[]));
    assert_eq!(review::before_write(&root, W).await, Ok(None));
    start(&root).await;
    write(&root, "a.txt", &lines(&[(1, "agent")]));
    let before = review::before_write(&root, W).await.unwrap().unwrap();
    write(&root, "a.txt", &lines(&[(1, "agent"), (20, "mine")]));
    write(&root, "dir/mine.txt", "mine\n");
    write(&root, "agent.txt", "agent, at the same moment\n");
    review::wrote(&root, W, &before, &["a.txt".into(), "dir".into()])
        .await
        .unwrap();
    end(&root).await;
    assert_eq!(paths(&root).await, ["a.txt", "agent.txt"]);
    assert_eq!(kept(&root, "a.txt"), lines(&[(20, "mine")]).trim());
}

#[tokio::test]
async fn a_commit_does_not_empty_the_review() {
    let (_t, root) = repo();
    start(&root).await;
    write(&root, "a.txt", "agent\n");
    git(&root, &["commit", "-qam", "by the agent"]);
    end(&root).await;
    write(&root, "b.txt", "mine\n");
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "by the person"]);
    assert_eq!(paths(&root).await, ["a.txt"]);
}

#[tokio::test]
async fn a_turn_the_host_never_saw_end_is_still_to_review() {
    let (_t, root) = repo();
    start(&root).await;
    write(&root, "a.txt", "agent\n");
    // The Host stopped here. Its next turn:
    start(&root).await;
    write(&root, "b.txt", "agent\n");
    end(&root).await;
    assert_eq!(paths(&root).await, ["a.txt", "b.txt"]);
}

#[tokio::test]
async fn what_the_base_branch_brings_is_not_to_review() {
    let (_t, root) = repo();
    write(&root, "both.txt", &lines(&[]));
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "both"]);
    git(&root, &["switch", "-qc", "work"]);
    write(&root, "both.txt", &lines(&[(1, "ours")]));
    git(&root, &["commit", "-qam", "ours"]);
    git(&root, &["switch", "-q", "main"]);
    write(&root, "theirs.txt", "theirs\n");
    write(&root, "a.txt", "theirs\n");
    write(&root, "both.txt", &lines(&[(20, "theirs")]));
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "theirs"]);
    git(&root, &["switch", "-q", "work"]);

    review::start(&root, W, Some("main")).await.unwrap();
    git(&root, &["merge", "-q", "--no-edit", "main"]);
    write(&root, "agent.txt", "agent\n");
    let during = to_review(&root, W, Some("main")).await;
    review::end(&root, W, Some("main")).await.unwrap();
    // A file both sides changed is the agent's merge: it is shown.
    let expected = [
        ("agent.txt".to_string(), false),
        ("both.txt".to_string(), false),
    ];
    assert_eq!(during, expected);
    review::start(&root, W, Some("main")).await.unwrap();
    assert_eq!(to_review(&root, W, Some("main")).await, expected);
}

#[tokio::test]
async fn a_busy_or_plain_directory_is_skipped() {
    let (tmp, root) = repo();
    let plain = tmp.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    assert_eq!(
        review::start(&plain, W, None).await,
        Err(SkipReason::NotGit)
    );
    write(&root, ".git/index.lock", "");
    let index = std::fs::read(root.join(".git/index")).unwrap();
    assert_eq!(
        review::start(&root, W, None).await,
        Err(SkipReason::Busy("index_lock"))
    );
    assert!(zwiim_refs(&root).is_empty());
    assert_eq!(std::fs::read(root.join(".git/index")).unwrap(), index);
}

#[tokio::test]
async fn a_repository_without_commits_has_a_review() {
    let (tmp, _) = repo();
    let root = tmp.path().join("unborn");
    std::fs::create_dir_all(&root).unwrap();
    git(&root, &["init", "-q"]);
    start(&root).await;
    write(&root, "a.txt", "agent\n");
    end(&root).await;
    assert_eq!(paths(&root).await, ["a.txt"]);
}

#[tokio::test]
async fn a_folder_and_a_file_can_take_each_others_place() {
    let (_t, root) = repo();
    write(&root, "x", "a file\n");
    write(&root, "y/z.txt", "in a folder\n");
    start(&root).await;
    end(&root).await;
    std::fs::remove_file(root.join("x")).unwrap();
    std::fs::remove_dir_all(root.join("y")).unwrap();
    write(&root, "x/in.txt", "mine\n");
    write(&root, "y", "mine\n");
    start(&root).await;
    assert!(paths(&root).await.is_empty());
}

#[tokio::test]
async fn forgetting_one_review_leaves_the_others_and_the_user_alone() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write(&root, "a.txt", "staged\n");
    git(&root, &["add", "a.txt"]);
    let index = std::fs::read(root.join(".git/index")).unwrap();
    start(&root).await;
    end(&root).await;
    review::start(&root, "w10", None).await.unwrap();
    review::forget(&root, W).await;
    assert_eq!(zwiim_refs(&root), ["refs/zwiim/reviews/w10/state"]);
    assert_eq!(git(&root, &["rev-parse", "HEAD"]), head);
    assert_eq!(std::fs::read(root.join(".git/index")).unwrap(), index);
}
