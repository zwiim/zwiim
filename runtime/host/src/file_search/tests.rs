use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use super::*;
use crate::commands::folders::get_file_tree;

fn write(root: &Path, rel: &str, body: &str) {
    let full = root.join(rel);
    std::fs::create_dir_all(full.parent().unwrap()).unwrap();
    std::fs::write(full, body).unwrap();
}

/// A workspace with ignored, hidden and plain files.
fn workspace() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".gitignore", "node_modules/\n*.log\nsrc/gen/\n");
    write(root, "node_modules/pkg/index.js", "module.exports = 1;\n");
    write(root, "debug.log", "needle in a log\n");
    write(root, ".env", "SECRET=needle\n");
    write(root, "src/main.rs", "fn main() {\n    let needle = 1;\n}\n");
    write(root, "src/gen/out.rs", "// needle generated\n");
    write(root, "src/.gitignore", "local.txt\n");
    write(root, "src/local.txt", "needle local\n");
    write(root, "README.md", "Needle in the readme\n");
    dir
}

fn names(entries: &[TreeEntry]) -> Vec<(String, bool)> {
    entries
        .iter()
        .map(|e| match e {
            TreeEntry::File { name, ignored, .. } | TreeEntry::Dir { name, ignored, .. } => {
                (name.clone(), *ignored)
            }
        })
        .collect()
}

async fn tree(root: &Path, sub: Option<&str>, rules: Rules) -> Vec<TreeEntry> {
    let dir = sub.map_or(root.to_path_buf(), |s| root.join(s));
    let mut nodes = get_file_tree(dir.to_string_lossy().into_owned(), Some(1))
        .await
        .unwrap();
    if let Some(sub) = sub {
        for node in &mut nodes {
            match node {
                FileTreeNode::File { path, .. } | FileTreeNode::Dir { path, .. } => {
                    *path = format!("{sub}/{path}")
                }
            }
        }
    }
    filter_tree(root, &dir, nodes, rules, Some(1))
}

fn go() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
}

#[tokio::test]
async fn the_tree_leaves_out_ignored_and_hidden_files_unless_asked() {
    let dir = workspace();
    let root = dir.path();
    let plain = names(&tree(root, None, Rules::default()).await);
    assert_eq!(
        plain,
        vec![("src".into(), false), ("README.md".into(), false)]
    );

    let all = names(
        &tree(
            root,
            None,
            Rules {
                include_ignored: true,
                include_hidden: true,
            },
        )
        .await,
    );
    assert!(all.contains(&("node_modules".into(), true)), "{all:?}");
    assert!(all.contains(&("debug.log".into(), true)), "{all:?}");
    assert!(all.contains(&(".env".into(), false)), "{all:?}");
    assert!(all.contains(&(".gitignore".into(), false)), "{all:?}");
    assert!(all.contains(&("README.md".into(), false)), "{all:?}");

    let hidden = names(
        &tree(
            root,
            None,
            Rules {
                include_ignored: false,
                include_hidden: true,
            },
        )
        .await,
    );
    assert!(
        hidden.contains(&(".env".into(), false))
            && !hidden.iter().any(|(n, _)| n == "node_modules")
    );
}

#[tokio::test]
async fn a_subfolder_keeps_the_ignore_files_above_it() {
    let dir = workspace();
    let root = dir.path();
    let src = names(&tree(root, Some("src"), Rules::default()).await);
    // `src/gen/` is named by the root's file, `local.txt` by src's own.
    assert_eq!(src, vec![("main.rs".into(), false)]);
    let all = names(
        &tree(
            root,
            Some("src"),
            Rules {
                include_ignored: true,
                include_hidden: false,
            },
        )
        .await,
    );
    assert_eq!(
        all,
        vec![
            ("gen".into(), true),
            ("local.txt".into(), true),
            ("main.rs".into(), false)
        ]
    );
    // An ignored folder asked for by path lists what it holds.
    let generated = names(&tree(root, Some("src/gen"), Rules::default()).await);
    assert_eq!(generated, vec![("out.rs".into(), false)]);
}

#[cfg(unix)]
#[tokio::test]
async fn what_sits_under_a_link_is_not_judged_ignored() {
    let dir = workspace();
    let root = dir.path();
    let other = tempfile::tempdir().unwrap();
    write(other.path(), "inside.txt", "x");
    std::os::unix::fs::symlink(other.path(), root.join("linked")).unwrap();
    let listed = names(&tree(root, Some("linked"), Rules::default()).await);
    assert_eq!(listed, vec![("inside.txt".into(), false)]);
}

#[test]
fn find_ranks_names_before_paths_and_skips_ignored_and_hidden() {
    let dir = workspace();
    let root = dir.path();
    write(root, "docs/main-notes.md", "");
    write(root, "main/other.rs", "");
    let paths = |r: FindResult| r.files.into_iter().map(|f| f.path).collect::<Vec<_>>();
    let found = paths(find(root, root, "MAIN", Rules::default(), 50, go()));
    assert_eq!(
        found,
        vec!["src/main.rs", "docs/main-notes.md", "main/other.rs"]
    );

    assert!(paths(find(root, root, "index", Rules::default(), 50, go())).is_empty());
    assert_eq!(
        paths(find(
            root,
            root,
            "index",
            Rules {
                include_ignored: true,
                include_hidden: false
            },
            50,
            go()
        )),
        vec!["node_modules/pkg/index.js"]
    );
    assert!(paths(find(root, root, ".env", Rules::default(), 50, go())).is_empty());
    assert_eq!(
        paths(find(
            root,
            root,
            ".env",
            Rules {
                include_ignored: false,
                include_hidden: true
            },
            50,
            go()
        )),
        vec![".env"]
    );

    // Scoped to a folder, and capped.
    assert_eq!(
        paths(find(
            root,
            &root.join("docs"),
            "main",
            Rules::default(),
            50,
            go()
        )),
        vec!["docs/main-notes.md"]
    );
    let capped = find(root, root, "main", Rules::default(), 1, go());
    assert!(capped.truncated);
    assert_eq!(capped.files.len(), 1);
}

#[test]
fn a_stopped_find_or_search_ends_at_once() {
    let dir = workspace();
    let root = dir.path();
    let stopped = Arc::new(AtomicBool::new(true));
    let found = find(root, root, "main", Rules::default(), 50, stopped.clone());
    assert!(found.truncated && found.files.is_empty());
    let re = pattern("needle", Matching::default()).unwrap();
    let searched = search(root, root, &re, Rules::default(), 50, stopped);
    assert!(searched.truncated && searched.matches.is_empty());
}

#[test]
fn a_newer_run_under_the_same_key_stops_the_older() {
    let first = Run::start(Some("files.find:w:q".into()));
    let stop = first.stop_flag();
    let second = Run::start(Some("files.find:w:q".into()));
    assert!(stop.load(Ordering::Relaxed));
    assert!(!second.stop_flag().load(Ordering::Relaxed));
    // The older one finishing leaves the newer one registered.
    drop(first);
    assert!(RUNNING.lock().unwrap().contains_key("files.find:w:q"));
    let other = Run::start(Some("files.find:w:other".into()));
    assert!(!second.stop_flag().load(Ordering::Relaxed));
    drop(second);
    drop(other);
    assert!(!RUNNING.lock().unwrap().contains_key("files.find:w:q"));
}

#[test]
fn search_matches_lines_and_honors_the_rules() {
    let dir = workspace();
    let root = dir.path();
    let re = pattern("needle", Matching::default()).unwrap();
    let hits = search(root, root, &re, Rules::default(), 50, go());
    let at: Vec<(&str, usize)> = hits
        .matches
        .iter()
        .map(|m| (m.path.as_str(), m.line))
        .collect();
    assert_eq!(at, vec![("README.md", 1), ("src/main.rs", 2)]);
    let m = &hits.matches[1];
    assert_eq!(&m.text[m.start..m.end], "needle");
    assert!(!hits.truncated);

    let all = search(
        root,
        root,
        &re,
        Rules {
            include_ignored: true,
            include_hidden: true,
        },
        50,
        go(),
    );
    let paths: Vec<&str> = all.matches.iter().map(|m| m.path.as_str()).collect();
    for p in [".env", "debug.log", "src/gen/out.rs", "src/local.txt"] {
        assert!(paths.contains(&p), "{p}: {paths:?}");
    }

    let exact = pattern(
        "Needle",
        Matching {
            case_sensitive: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        search(root, root, &exact, Rules::default(), 50, go())
            .matches
            .len(),
        1
    );
    let word = pattern(
        "need",
        Matching {
            whole_word: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(search(root, root, &word, Rules::default(), 50, go())
        .matches
        .is_empty());
    let re = pattern(
        r"let \w+ =",
        Matching {
            regex: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        search(root, root, &re, Rules::default(), 50, go()).matches[0].path,
        "src/main.rs"
    );
    assert_eq!(
        search(
            root,
            root,
            &pattern("needle", Matching::default()).unwrap(),
            Rules::default(),
            1,
            go()
        )
        .matches
        .len(),
        1
    );
    assert!(
        search(
            root,
            root,
            &pattern("needle", Matching::default()).unwrap(),
            Rules::default(),
            1,
            go()
        )
        .truncated
    );
}

#[test]
fn search_skips_binary_large_and_linked_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut binary = b"needle".to_vec();
    binary.push(0);
    std::fs::write(root.join("blob.bin"), binary).unwrap();
    let mut big = "needle\n".to_string();
    big.push_str(&"x".repeat(SEARCH_FILE_MAX_BYTES as usize));
    std::fs::write(root.join("big.txt"), big).unwrap();
    std::fs::write(root.join("small.txt"), "needle\n").unwrap();
    #[cfg(unix)]
    {
        let outside = tempfile::tempdir().unwrap();
        write(outside.path(), "secret.txt", "needle outside\n");
        std::os::unix::fs::symlink(outside.path().join("secret.txt"), root.join("link.txt"))
            .unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("out")).unwrap();
        let re = pattern("needle", Matching::default()).unwrap();
        let hits = search(root, root, &re, Rules::default(), 50, go());
        let paths: Vec<&str> = hits.matches.iter().map(|m| m.path.as_str()).collect();
        assert_eq!(paths, vec!["small.txt"]);
        // Find never walks through the folder link either.
        assert!(find(root, root, "secret", Rules::default(), 50, go())
            .files
            .is_empty());
    }
}

#[test]
fn a_long_line_is_cut_around_its_match() {
    let line = format!("{}é needle {}", "a".repeat(500), "b".repeat(500));
    let start = line.find("needle").unwrap();
    let m = excerpt("f", 3, &line, start, start + 6);
    assert_eq!(m.text.chars().count(), SEARCH_LINE_CHARS);
    let units: Vec<u16> = m.text.encode_utf16().collect();
    assert_eq!(
        String::from_utf16(&units[m.start..m.end]).unwrap(),
        "needle"
    );
    let short = excerpt("f", 1, "x needle", 2, 8);
    assert_eq!(
        (short.text.as_str(), short.start, short.end),
        ("x needle", 2, 8)
    );
}

#[test]
fn bad_queries_are_refused() {
    assert!(pattern("", Matching::default()).is_err());
    assert!(pattern(
        "(",
        Matching {
            regex: true,
            ..Default::default()
        }
    )
    .is_err());
    assert!(pattern("(", Matching::default()).is_ok());
}

#[cfg(unix)]
#[test]
fn a_scope_must_stay_inside_the_workspace() {
    let dir = workspace();
    let root = dir.path();
    let outside = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), root.join("away")).unwrap();
    for bad in ["../", "/etc", "away", "src/../..", "missing", "README.md"] {
        assert!(scope_dir(root, Some(bad)).is_err(), "{bad}");
    }
    let real = zwiim_platform::paths::resolve(&root).unwrap();
    assert_eq!(
        scope_dir(root, Some("src")).unwrap(),
        (real.clone(), real.join("src"))
    );
    assert_eq!(
        scope_dir(root, Some("")).unwrap(),
        (real.clone(), real.clone())
    );
    assert_eq!(scope_dir(root, None).unwrap(), (real.clone(), real));
    // A link inside that stays inside is walked as the folder it resolves to.
    std::os::unix::fs::symlink(root.join("src"), root.join("alias")).unwrap();
    assert_eq!(
        scope_dir(root, Some("alias")).unwrap().1,
        zwiim_platform::paths::resolve(&root).unwrap().join("src")
    );
}
