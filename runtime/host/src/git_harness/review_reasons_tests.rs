//! What an agent says of its changes, against real temporary repositories.

use std::path::Path;

use super::checkpoint_tests::{git, repo, write};
use super::review;
use super::review_decide::{decide, detail, put_back, Decision, Target};
use super::review_reasons::{explain, Explained, Explanation, Reason, Words};

const W: &str = "w1";

fn lines(changed: &[(usize, &str)]) -> String {
    (1..=30)
        .map(|n| match changed.iter().find(|(at, _)| *at == n) {
            Some((_, text)) => format!("{text}\n"),
            None => format!("line {n}\n"),
        })
        .collect()
}

fn said(file: &str, near: Option<&str>, what: &str) -> Explanation {
    Explanation {
        file: file.into(),
        near: near.map(Into::into),
        words: Words {
            what: what.into(),
            ..Words::default()
        },
    }
}

async fn say(root: &Path, all: &[Explanation]) -> Explained {
    explain(root, W, None, "claude_code", all).await.unwrap()
}

/// What is said of each change of `path`; `~` before what was said earlier.
async fn told(root: &Path, path: &str) -> Vec<String> {
    let shown = |r: Option<Reason>| match r {
        None => "-".to_string(),
        Some(r) => format!("{}{}", if r.edited { "~" } else { "" }, r.words.what),
    };
    detail(root, W, None, path)
        .await
        .unwrap()
        .reasons
        .into_iter()
        .map(shown)
        .collect()
}

/// `a.txt` with these lines written by a turn that is still under way.
async fn changed(root: &Path, now: &[(usize, &str)]) {
    write(root, "a.txt", &lines(&[]));
    review::start(root, W, None).await.unwrap();
    write(root, "a.txt", &lines(now));
}

async fn decided(root: &Path, n: usize, decision: Decision) -> String {
    let d = detail(root, W, None, "a.txt").await.unwrap();
    let target = Target {
        file: Some("a.txt".into()),
        change: Some(d.changes[n]),
        seen: Some((d.kept_id, d.now_id)),
        ..Target::default()
    };
    decide(root, W, None, &target, decision)
        .await
        .unwrap()
        .put_back
}

#[tokio::test]
async fn each_change_has_the_words_said_of_its_text() {
    let (_t, root) = repo();
    changed(&root, &[(2, "fn  one() {"), (15, "two"), (28, "three")]).await;
    let done = say(
        &root,
        &[
            said("a.txt", Some("fn one()"), "First"),
            said("a.txt", None, "The rest"),
            said("a.txt", Some("nowhere"), "Lost"),
            said("b.txt", None, "No such file"),
        ],
    )
    .await;
    assert_eq!(
        done,
        Explained {
            recorded: 3,
            missed: vec![2, 3]
        }
    );
    assert_eq!(
        told(&root, "a.txt").await,
        ["First", "The rest", "The rest"]
    );
    // Said again of one: the others keep theirs, in the next turn too.
    review::end(&root, W, None).await.unwrap();
    review::start(&root, W, None).await.unwrap();
    say(&root, &[said("a.txt", Some("two"), "Second")]).await;
    assert_eq!(told(&root, "a.txt").await, ["First", "Second", "The rest"]);
}

#[tokio::test]
async fn words_stay_with_their_change_as_others_are_decided_on() {
    let (_t, root) = repo();
    changed(
        &root,
        &[(2, "same\nsame"), (15, "same\nsame"), (28, "same\nsame")],
    )
    .await;
    // Removed lines tell alike additions apart.
    say(
        &root,
        &[
            said("a.txt", Some("line 2"), "One"),
            said("a.txt", Some("line 15"), "Two"),
            said("a.txt", Some("line 28"), "Three"),
        ],
    )
    .await;
    assert_eq!(told(&root, "a.txt").await, ["One", "Two", "Three"]);
    let back = decided(&root, 0, Decision::Undo).await;
    assert_eq!(told(&root, "a.txt").await, ["Two", "Three"]);
    put_back(&root, W, None, &back).await.unwrap();
    assert_eq!(told(&root, "a.txt").await, ["One", "Two", "Three"]);
    decided(&root, 1, Decision::Keep).await;
    assert_eq!(told(&root, "a.txt").await, ["One", "Three"]);
}

#[tokio::test]
async fn an_edit_after_the_words_shows_and_another_change_has_none() {
    let (_t, root) = repo();
    changed(&root, &[(2, "a\nb\nc")]).await;
    say(&root, &[said("a.txt", None, "Adds three")]).await;
    write(&root, "a.txt", &lines(&[(2, "a\nb\nd"), (20, "new")]));
    assert_eq!(told(&root, "a.txt").await, ["~Adds three", "-"]);
    write(&root, "a.txt", &lines(&[(2, "x\ny\nz")]));
    assert_eq!(told(&root, "a.txt").await, ["-"]);
}

/// What was said of a change is not lost to words on the rest of its file,
/// and words go to the change they fit best, whatever order they come in.
#[tokio::test]
async fn words_go_where_they_fit_best() {
    let (_t, root) = repo();
    changed(
        &root,
        &[
            (2, "let limit = 1;"),
            (15, "let limit = 1;\nlet limit_max = 2;"),
            (28, "end"),
        ],
    )
    .await;
    let done = say(
        &root,
        &[
            said("a.txt", Some("limit"), "Both"),
            said("a.txt", Some("let limit_max = 2;"), "The most"),
            said("a.txt", Some("nowhere"), "Lost"),
        ],
    )
    .await;
    assert_eq!(
        done,
        Explained {
            recorded: 2,
            missed: vec![2]
        }
    );
    assert_eq!(told(&root, "a.txt").await, ["Both", "The most", "-"]);
    say(&root, &[said("a.txt", None, "Later")]).await;
    assert_eq!(told(&root, "a.txt").await, ["Both", "The most", "Later"]);
}

#[tokio::test]
async fn alike_changes_take_alike_words_in_turn() {
    let (_t, root) = repo();
    let with = |at: &[usize]| -> String {
        (1..=30)
            .map(|n| {
                format!(
                    "line {n}\n{}",
                    if at.contains(&n) { "log(x);\n" } else { "" }
                )
            })
            .collect()
    };
    write(&root, "a.txt", &with(&[]));
    review::start(&root, W, None).await.unwrap();
    write(&root, "a.txt", &with(&[2, 15, 28]));
    say(
        &root,
        &[
            said("a.txt", Some("log(x);"), "One"),
            said("a.txt", Some("log(x);"), "Two"),
        ],
    )
    .await;
    assert_eq!(told(&root, "a.txt").await, ["One", "Two", "Two"]);
}

#[tokio::test]
async fn changes_that_share_only_brackets_share_no_words() {
    let (_t, root) = repo();
    write(&root, "a.txt", &lines(&[]));
    review::start(&root, W, None).await.unwrap();
    let with = |a: &str, b: &str| {
        lines(&[])
            .replace("line 5\n", &format!("line 5\n{a}"))
            .replace("line 20\n", &format!("line 20\n{b}"))
    };
    write(&root, "a.txt", &with("return a;\n}\n", ""));
    say(&root, &[said("a.txt", None, "Returns a")]).await;
    write(&root, "a.txt", &with("return a;\n}\n", "return b;\n}\n"));
    decided(&root, 0, Decision::Keep).await;
    assert_eq!(told(&root, "a.txt").await, ["-"]);
}

/// Undone, a change has its words when it is put back, whatever was said in
/// between; renamed, its file keeps them.
#[tokio::test]
async fn words_wait_for_what_can_be_put_back_and_follow_a_rename() {
    let (_t, root) = repo();
    changed(&root, &[(2, "A")]).await;
    write(&root, "b.txt", "new\n");
    say(&root, &[said("a.txt", None, "Of a")]).await;
    let back = decided(&root, 0, Decision::Undo).await;
    say(&root, &[said("b.txt", None, "Of b")]).await;
    put_back(&root, W, None, &back).await.unwrap();
    assert_eq!(told(&root, "a.txt").await, ["Of a"]);
    assert_eq!(told(&root, "b.txt").await, ["Of b"]);

    let before = review::before_rename(&root, W).await.unwrap().unwrap();
    std::fs::rename(root.join("b.txt"), root.join("c.txt")).unwrap();
    review::renamed(&root, W, &before, "b.txt", "c.txt")
        .await
        .unwrap();
    assert_eq!(told(&root, "c.txt").await, ["Of b"]);
}

#[tokio::test]
async fn words_are_one_line_and_cut() {
    let (_t, root) = repo();
    changed(&root, &[(2, "A")]).await;
    let long = Explanation {
        words: Words {
            what: format!("Adds\n  {}", "é".repeat(200)),
            why: Some("y".repeat(280)),
            instead_of: Some("  \n".into()),
            look_at: Some("word, ".repeat(60)),
        },
        ..said("a.txt", None, "")
    };
    say(&root, &[long]).await;
    let told = detail(&root, W, None, "a.txt")
        .await
        .unwrap()
        .reasons
        .remove(0)
        .unwrap();
    assert_eq!(told.agent, "claude_code");
    assert!(told.words.what.starts_with("Adds éé") && told.words.what.ends_with("é…"));
    assert_eq!(told.words.what.chars().count(), 120);
    assert_eq!(told.words.why.unwrap().len(), 280);
    assert_eq!(told.words.instead_of, None);
    let look_at = told.words.look_at.unwrap();
    assert!(
        look_at.chars().count() <= 280 && look_at.ends_with("word, word…"),
        "{look_at}"
    );
}

#[tokio::test]
async fn nothing_is_said_without_a_review_or_words_and_they_go_with_it() {
    let (_t, root) = repo();
    assert_eq!(
        say(&root, &[said("a.txt", None, "x")]).await,
        Explained {
            recorded: 0,
            missed: vec![0]
        }
    );
    changed(&root, &[(2, "A")]).await;
    assert_eq!(
        say(&root, &[said("a.txt", None, " ")]).await,
        Explained {
            recorded: 0,
            missed: vec![0]
        }
    );
    say(&root, &[said("a.txt", None, "x")]).await;
    review::forget(&root, W).await;
    assert_eq!(git(&root, &["for-each-ref", "refs/zwiim/reviews"]), "");
}
