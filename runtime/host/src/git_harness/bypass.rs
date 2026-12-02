//! Whether the user can merge a pull request past its base's required checks
//! and review, with `gh pr merge --admin`. Asked of GitHub, never assumed:
//! anything GitHub does not say, or a `gh` that fails, reads as no.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Deserialize;

use super::run::{self, Output, GITHUB_READ};
use super::GitHost;

/// How long an answer stands. Permissions and rules rarely change, and a
/// merge GitHub refuses says so anyway.
const FRESH_FOR: Duration = Duration::from_secs(10 * 60);
/// How long "GitHub didn't say" stands before it is asked again.
const UNKNOWN_FOR: Duration = Duration::from_secs(60);

/// When GitHub was asked, and what it said (`None`: it didn't say).
type Answer = (Instant, Option<bool>);
/// Repository root, base branch, `gh` login.
type Key = (String, String, String);

/// Whether the user may bypass every rule GitHub enforces on `base` in
/// `root`'s repository: a repository admin (or maintainer) whom branch
/// protection doesn't hold (`enforce_admins` off) and every ruleset on the
/// branch lets bypass. Cached per repository, branch and `gh` account for
/// [`FRESH_FOR`], so signing in as someone else asks again.
pub(super) async fn can_bypass(host: &GitHost<'_>, root: &str, base: &str) -> bool {
    static CACHE: OnceLock<Mutex<HashMap<Key, Answer>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    // From gh's own config: no network.
    let login = super::account::github_login_local(host.gh, root)
        .await
        .unwrap_or_default();
    let key = (root.to_string(), base.to_string(), login);
    if let Some((at, answer)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        let fresh = if answer.is_some() {
            FRESH_FOR
        } else {
            UNKNOWN_FOR
        };
        if at.elapsed() < fresh {
            return answer.unwrap_or(false);
        }
    }
    let answer = ask(host, root, base).await;
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (Instant::now(), answer));
    answer.unwrap_or(false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoAccess {
    #[serde(default)]
    viewer_permission: String,
    #[serde(default)]
    name_with_owner: String,
}

#[derive(Deserialize)]
struct Protection {
    #[serde(default)]
    enforce_admins: Option<Enabled>,
}

#[derive(Deserialize)]
struct Enabled {
    #[serde(default)]
    enabled: bool,
}

#[derive(Deserialize)]
struct BranchRule {
    #[serde(default)]
    ruleset_id: Option<u64>,
}

#[derive(Deserialize)]
struct Ruleset {
    #[serde(default)]
    current_user_can_bypass: Option<String>,
}

/// `None` where GitHub's answer is unknown.
async fn ask(host: &GitHost<'_>, root: &str, base: &str) -> Option<bool> {
    // A branch name GitHub gave us, but it goes into a URL path: plain names only.
    if base.is_empty()
        || base.starts_with('-')
        || !base
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'))
    {
        return None;
    }
    let repo: RepoAccess = json(
        &read(
            host,
            root,
            &["repo", "view", "--json", "viewerPermission,nameWithOwner"],
        )
        .await?,
    )?;
    let admin = match repo.viewer_permission.as_str() {
        "ADMIN" => true,
        "MAINTAIN" => false,
        _ => return Some(false),
    };
    let nwo = repo.name_with_owner;
    if nwo.is_empty() {
        return None;
    }

    // Classic branch protection: only admins bypass it, and only while it
    // doesn't include administrators.
    let protection = read(
        host,
        root,
        &["api", &format!("repos/{nwo}/branches/{base}/protection")],
    )
    .await?;
    if protection.status.success() {
        let p: Protection = json(&protection)?;
        if !admin || p.enforce_admins.is_some_and(|e| e.enabled) {
            return Some(false);
        }
    } else if !protection.text().contains("Branch not protected") {
        return None;
    }

    // Rulesets on the branch: each must let this user bypass.
    let rules = read(
        host,
        root,
        &["api", &format!("repos/{nwo}/rules/branches/{base}")],
    )
    .await?;
    if !rules.status.success() {
        return None;
    }
    let rules: Vec<BranchRule> = json(&rules)?;
    let mut ids: Vec<u64> = rules.iter().filter_map(|r| r.ruleset_id).collect();
    ids.sort_unstable();
    ids.dedup();
    for id in ids {
        let out = read(host, root, &["api", &format!("repos/{nwo}/rulesets/{id}")]).await?;
        if !out.status.success() {
            return None;
        }
        let ruleset: Ruleset = json(&out)?;
        match ruleset.current_user_can_bypass.as_deref() {
            Some("always" | "pull_requests_only" | "exempt") => {}
            Some(_) => return Some(false),
            None => return None,
        }
    }
    Some(true)
}

/// `gh <args>` read-only; `None` when it could not run at all.
async fn read(host: &GitHost<'_>, root: &str, args: &[&str]) -> Option<Output> {
    let program = run::find_gh(host.gh).ok()?;
    let mut cmd = run::gh(&program, root);
    cmd.args(args);
    run::run(cmd, GITHUB_READ, "gh bypass check").await.ok()
}

fn json<T: serde::de::DeserializeOwned>(out: &Output) -> Option<T> {
    if !out.status.success() {
        return None;
    }
    serde_json::from_str(out.stdout.trim()).ok()
}
