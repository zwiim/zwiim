use std::time::{Duration, SystemTime};

use super::*;

fn touch(path: &Path, text: &str, at: SystemTime) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(at)
        .unwrap();
}

fn ago(secs: u64) -> SystemTime {
    SystemTime::now() - Duration::from_secs(secs)
}

fn claude_line(cwd: &Path) -> String {
    format!(
        "{{\"type\":\"summary\"}}\n{{\"type\":\"user\",\"cwd\":{}}}\n",
        serde_json::json!(cwd.to_str().unwrap())
    )
}

fn codex_line(cwd: &Path) -> String {
    format!(
        "{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":{}}}}}\n",
        serde_json::json!(cwd.to_str().unwrap())
    )
}

#[test]
fn only_folders_that_still_exist_newest_first_each_once() {
    let tmp = tempfile::tempdir().unwrap();
    let root = zwiim_platform::paths::resolve(tmp.path()).unwrap();
    let (alpha, beta, gone) = (root.join("alpha"), root.join("beta"), root.join("gone"));
    let worktrees = root.join("worktrees");
    let worktree = worktrees.join("repo").join("abc123");
    for dir in [&alpha, &beta, &worktree] {
        std::fs::create_dir_all(dir).unwrap();
    }

    let claude = root.join("claude-projects");
    // Alpha's newest transcript names it; an older one is ignored.
    touch(
        &claude.join("-alpha/old.jsonl"),
        "{\"cwd\":\"/elsewhere\"}\n",
        ago(9000),
    );
    touch(
        &claude.join("-alpha/new.jsonl"),
        &claude_line(&alpha),
        ago(300),
    );
    // A folder that was deleted since.
    touch(&claude.join("-gone/s.jsonl"), &claude_line(&gone), ago(10));
    // One of Zwiim's own worktrees.
    touch(
        &claude.join("-wt/s.jsonl"),
        &claude_line(&worktree),
        ago(20),
    );
    // Not a transcript.
    touch(&claude.join("-beta/notes.txt"), &claude_line(&beta), ago(5));

    let codex = root.join("codex-sessions");
    touch(
        &codex.join("2026/11/30/rollout-a.jsonl"),
        &codex_line(&beta),
        ago(100),
    );
    touch(
        &codex.join("2026/11/29/rollout-b.jsonl"),
        &codex_line(&alpha),
        ago(7000),
    );
    touch(
        &codex.join("2026/11/29/rollout-c.jsonl"),
        "not json\n",
        ago(7000),
    );

    let sources = Sources {
        claude_projects: Some(claude),
        codex_sessions: Some(codex),
    };
    let found = scan(&sources, &worktrees);
    let paths: Vec<&str> = found.iter().map(|p| p.path.as_str()).collect();
    assert_eq!(paths, [beta.to_str().unwrap(), alpha.to_str().unwrap()]);
    assert_eq!(found[0].name, "beta");
    assert_eq!(found[0].agents, ["codex"]);
    // Both agents worked in alpha; its newest use counts.
    assert_eq!(found[1].agents, ["claude_code", "codex"]);
    assert!(found[0].last_used_at > found[1].last_used_at);
}

#[test]
fn no_history_is_no_projects_and_the_list_is_capped() {
    let tmp = tempfile::tempdir().unwrap();
    let none = Sources {
        claude_projects: Some(tmp.path().join("missing")),
        codex_sessions: None,
    };
    assert!(scan(&none, tmp.path()).is_empty());

    let root = zwiim_platform::paths::resolve(tmp.path()).unwrap();
    let claude = root.join("claude");
    for i in 0..(MAX_PROJECTS + 5) {
        let project = root.join(format!("p{i}"));
        std::fs::create_dir_all(&project).unwrap();
        touch(
            &claude.join(format!("-p{i}/s.jsonl")),
            &claude_line(&project),
            ago(i as u64 + 1),
        );
    }
    let many = Sources {
        claude_projects: Some(claude),
        codex_sessions: None,
    };
    let found = scan(&many, &root.join("worktrees"));
    assert_eq!(found.len(), MAX_PROJECTS);
    assert_eq!(found[0].name, "p0");
}
