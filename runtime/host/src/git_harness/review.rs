//! What an agent changed and the person has not decided on yet.
//!
//! Per workspace, a record of the files *as last kept*. What is to review is
//! the difference between that and the worktree, whichever tool wrote it:
//! nothing here knows or asks which agent ran. The record is one parentless
//! commit at `refs/zwiim/reviews/<workspace>/state`, never on a branch and
//! never pushed, whose tree holds
//!
//! - `kept`: the files as last kept;
//! - `seen`: the files as the last turn left them (or as the one under way
//!   found them), so that what changed since, between turns, is known to be
//!   the person's;
//! - `yours`: the paths where the person's lines and the agent's could not be
//!   told apart, NUL-separated.
//!
//! One commit, so the three always move together. HEAD, the index and
//! branches are never touched, and the record outlives messages, commits and
//! a Host restart.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use super::checkpoint::{
    checked, commit, delete_refs, git_ok, ref_safe, repo_root, snapshot, with_index, SkipReason,
    Snapshot, BUDGET,
};
use super::run::{git, run_bytes, run_with_input};

const NAMESPACE: &str = "refs/zwiim/reviews";
/// A submodule's entry: its commit is not a file to keep or undo.
const GITLINK: &str = "160000";
const OPEN: &str = "Zwiim-Open: 1";
const HEAD: &str = "Zwiim-Head: ";

/// A file in a tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Entry {
    pub mode: String,
    pub oid: String,
}

impl Entry {
    fn is_text_like(&self) -> bool {
        self.mode.starts_with("100")
    }
}

/// One path that differs between two trees; `None` where it is not there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Delta {
    pub old: Option<Entry>,
    pub new: Option<Entry>,
}

pub(super) type Deltas = BTreeMap<String, Delta>;

/// The stored record.
#[derive(Debug, Clone)]
pub(super) struct Record {
    /// The commit it was read from; `None` for one not stored yet.
    oid: Option<String>,
    pub kept: String,
    pub seen: String,
    pub yours: BTreeSet<String>,
    /// A turn is under way, or the Host stopped during one.
    pub open: bool,
    /// HEAD when the turn began.
    head: Option<String>,
}

/// The record against the worktree as it is now.
pub(super) struct Now {
    pub record: Record,
    pub tree: String,
    /// kept → worktree, without submodules.
    pub pending: Deltas,
}

pub(super) fn ref_name(id: &str, what: &str) -> String {
    format!("{NAMESPACE}/{id}/{what}")
}

/// `root` as a repository workspace `id`'s record can live in.
pub(super) fn review_root<'a>(root: &'a Path, id: &str) -> Result<&'a str, SkipReason> {
    let root = repo_root(root).ok_or(SkipReason::NotGit)?;
    if !ref_safe(id) {
        return Err(SkipReason::Failed("invalid workspace id".into()));
    }
    Ok(root)
}

/// A turn begins and no other is under way: what the person changed since the
/// last one is kept. `base` is the branch the workspace is for, when known.
/// Never takes longer than a checkpoint may: a prompt waits for it.
///
/// When the worktree cannot be read (mid-merge, say), a record there is still
/// says a turn is under way: what follows is not taken for the person's.
pub async fn start(root: &Path, id: &str, base: Option<&str>) -> Result<(), SkipReason> {
    let root = review_root(root, id)?;
    let started = begin(root, id, base).await;
    if started.is_err() {
        within(async {
            match load(root, id).await? {
                Some(mut record) if !record.open => {
                    record.open = true;
                    save(root, id, &record).await
                }
                _ => Ok(()),
            }
        })
        .await?;
    }
    started
}

async fn begin(root: &str, id: &str, base: Option<&str>) -> Result<(), SkipReason> {
    within(async {
        let snap = snapshot(root).await?;
        let mut record = match load(root, id).await? {
            Some(record) => settle(root, record, &snap, base).await?.record,
            None => Record {
                oid: None,
                kept: snap.worktree_tree.clone(),
                seen: String::new(),
                yours: BTreeSet::new(),
                open: false,
                head: None,
            },
        };
        record.seen = snap.worktree_tree;
        record.head = snap.head;
        record.open = true;
        save(root, id, &record).await
    })
    .await
}

/// The last turn under way ended: the worktree as it left it. What changes
/// from here on is the person's.
pub async fn end(root: &Path, id: &str, base: Option<&str>) -> Result<(), SkipReason> {
    let root = review_root(root, id)?;
    within(async {
        let Some(record) = load(root, id).await? else {
            return Ok(());
        };
        let snap = snapshot(root).await?;
        let mut record = settle(root, record, &snap, base).await?.record;
        record.seen = snap.worktree_tree;
        record.open = false;
        save(root, id, &record).await
    })
    .await
}

/// The worktree before the person writes during a turn, for [`wrote`]; `None`
/// when no turn is under way: what changes then is the person's already.
pub async fn before_write(root: &Path, id: &str) -> Result<Option<String>, SkipReason> {
    let root = review_root(root, id)?;
    match load(root, id).await? {
        Some(record) if record.open => Ok(Some(snapshot(root).await?.worktree_tree)),
        _ => Ok(None),
    }
}

/// The person wrote `paths` (files or folders) during a turn: that is kept.
pub async fn wrote(
    root: &Path,
    id: &str,
    before: &str,
    paths: &[String],
) -> Result<(), SkipReason> {
    let root = review_root(root, id)?;
    let Some(mut record) = load(root, id).await? else {
        return Ok(());
    };
    let now = snapshot(root).await?.worktree_tree;
    let mut theirs = delta(root, before, &now).await?;
    theirs.retain(|path, _| {
        paths.iter().any(|p| {
            path == p
                || path
                    .strip_prefix(p.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    });
    fold(root, &mut record, before, theirs).await?;
    save(root, id, &record).await
}

/// The worktree now, for [`renamed`]; `None` without a review.
pub async fn before_rename(root: &Path, id: &str) -> Result<Option<String>, SkipReason> {
    let root = review_root(root, id)?;
    match load(root, id).await? {
        Some(_) => Ok(Some(snapshot(root).await?.worktree_tree)),
        None => Ok(None),
    }
}

/// The person renamed file or folder `from` to `to`. The kept files are too,
/// so what is to review in it goes with it, and the rename itself is not.
pub async fn renamed(
    root: &Path,
    id: &str,
    before: &str,
    from: &str,
    to: &str,
) -> Result<(), SkipReason> {
    let root = review_root(root, id)?;
    let Some(mut record) = load(root, id).await? else {
        return Ok(());
    };
    if !record.open {
        let seen = record.seen.clone();
        let theirs = delta(root, &seen, before).await?;
        fold(root, &mut record, &seen, theirs).await?;
        record.seen = snapshot(root).await?.worktree_tree;
    }
    record.kept = moved(root, &record.kept, from, to).await?;
    record.yours = record
        .yours
        .iter()
        .map(|p| rebased(p, from, to).unwrap_or(p.clone()))
        .collect();
    save(root, id, &record).await?;
    super::review_reasons::renamed(root, id, from, to).await
}

/// `path` with `to` in place of `from`, which is it or a folder over it.
pub(super) fn rebased(path: &str, from: &str, to: &str) -> Option<String> {
    match path.strip_prefix(from)? {
        "" => Some(to.to_string()),
        rest => rest.starts_with('/').then(|| format!("{to}{rest}")),
    }
}

/// `tree` with `from` at `to`.
async fn moved(root: &str, tree: &str, from: &str, to: &str) -> Result<String, SkipReason> {
    let spec = format!(":(literal){from}");
    let out = git_ok(
        root,
        &["ls-tree", "-r", "-z", "--full-tree", tree, "--", &spec],
        "read kept files",
    )
    .await?;
    let mut entries = BTreeMap::new();
    for line in out.stdout.split('\0').filter(|l| !l.is_empty()) {
        let Some((meta, path)) = line.split_once('\t') else {
            continue;
        };
        let mut meta = meta.split(' ');
        let (Some(mode), _, Some(oid)) = (meta.next(), meta.next(), meta.next()) else {
            continue;
        };
        let Some(now) = rebased(path, from, to) else {
            continue;
        };
        entries.insert(path.to_string(), None);
        entries.insert(
            now,
            Some(Entry {
                mode: mode.to_string(),
                oid: oid.to_string(),
            }),
        );
    }
    with_entries(root, tree, &entries).await
}

/// Forget workspace `id`'s review. The files stay as they are.
pub async fn forget(root: &Path, id: &str) {
    let Ok(root) = review_root(root, id) else {
        return;
    };
    let prefix = format!("{NAMESPACE}/{id}/");
    match git_ok(
        root,
        &["for-each-ref", "--format=%(refname)", &prefix],
        "list reviews",
    )
    .await
    {
        Ok(out) => {
            let refs: Vec<String> = out.stdout.lines().map(str::to_string).collect();
            delete_refs(root, &refs).await;
        }
        Err(reason) => tracing::warn!(
            reason = reason.as_str(),
            "[zwiim] review cleanup failed: could not list them"
        ),
    }
}

async fn within<T>(
    work: impl std::future::Future<Output = Result<T, SkipReason>>,
) -> Result<T, SkipReason> {
    tokio::time::timeout(BUDGET, work)
        .await
        .unwrap_or(Err(SkipReason::Timeout))
}

// ── the record ──────────────────────────────────────────────────────────

pub(super) async fn load(root: &str, id: &str) -> Result<Option<Record>, SkipReason> {
    let name = ref_name(id, "state");
    let out = git_ok(
        root,
        &[
            "for-each-ref",
            "--format=%(objectname)%00%(contents)",
            &name,
        ],
        "read review",
    )
    .await?;
    let Some((oid, message)) = out.stdout.split_once('\0') else {
        return Ok(None);
    };
    let oid = oid.trim().to_string();
    let parts = named_trees(root, &oid).await?;
    let part = |name: &str| {
        parts
            .get(name)
            .cloned()
            .ok_or_else(|| SkipReason::Failed("read review: incomplete record".into()))
    };
    let yours = cat(root, &part("yours")?).await?;
    Ok(Some(Record {
        kept: part("kept")?,
        seen: part("seen")?,
        yours: named_paths(&yours),
        open: message.lines().any(|l| l == OPEN),
        head: message
            .lines()
            .find_map(|l| l.strip_prefix(HEAD))
            .map(|h| h.trim().to_string()),
        oid: Some(oid),
    }))
}

/// Store `record` over the one it was read from; a record that moved
/// meanwhile is not overwritten.
pub(super) async fn save(root: &str, id: &str, record: &Record) -> Result<(), SkipReason> {
    let yours = hash(root, joined(record.yours.iter()).as_bytes()).await?;
    let tree = tree_of(
        root,
        &[
            ("kept", "tree", &record.kept),
            ("seen", "tree", &record.seen),
            ("yours", "blob", &yours),
        ],
    )
    .await?;
    let mut trailers = format!("Zwiim-Workspace: {id}\n");
    if let Some(head) = &record.head {
        trailers.push_str(&format!("{HEAD}{head}\n"));
    }
    if record.open {
        trailers.push_str(&format!("{OPEN}\n"));
    }
    let new = commit(root, &tree, &format!("zwiim review {id}"), &trailers).await?;
    let old = record.oid.as_deref().unwrap_or("");
    git_ok(
        root,
        &["update-ref", &ref_name(id, "state"), &new, old],
        "store review",
    )
    .await?;
    Ok(())
}

/// `paths` as one text, which [`named_paths`] reads.
pub(super) fn joined<'a>(paths: impl Iterator<Item = &'a String>) -> String {
    paths.map(|p| format!("{p}\0")).collect()
}

pub(super) fn named_paths(joined: &[u8]) -> BTreeSet<String> {
    String::from_utf8_lossy(joined)
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .collect()
}

/// The objects a record's commit names, by name.
pub(super) async fn named_trees(
    root: &str,
    rev: &str,
) -> Result<BTreeMap<String, String>, SkipReason> {
    let out = git_ok(root, &["ls-tree", "-z", rev], "read review").await?;
    Ok(out
        .stdout
        .split('\0')
        .filter_map(|line| {
            let (meta, name) = line.split_once('\t')?;
            Some((name.to_string(), meta.rsplit(' ').next()?.to_string()))
        })
        .collect())
}

pub(super) async fn tree_of(
    root: &str,
    parts: &[(&str, &str, &str)],
) -> Result<String, SkipReason> {
    let input: String = parts
        .iter()
        .map(|(name, kind, oid)| {
            let mode = if *kind == "tree" { "040000" } else { "100644" };
            format!("{mode} {kind} {oid}\t{name}\0")
        })
        .collect();
    let mut cmd = git(root);
    cmd.args(["mktree", "-z"]);
    let out = checked(
        run_with_input(cmd, input.as_bytes(), BUDGET, "write review").await,
        "write review",
    )?;
    Ok(out.stdout.trim().to_string())
}

/// The bytes of blob `oid`, as Git stores them.
pub(super) async fn cat(root: &str, oid: &str) -> Result<Vec<u8>, SkipReason> {
    let mut cmd = git(root);
    cmd.args(["cat-file", "blob", oid]);
    match run_bytes(cmd, None, BUDGET, "read file").await {
        Ok(out) if out.status.success() => Ok(out.stdout),
        Ok(_) => Err(SkipReason::Failed("read file".into())),
        Err(e) => Err(SkipReason::Failed(e.to_string())),
    }
}

/// Store `bytes` as they are, as a blob. Its oid.
pub(super) async fn hash(root: &str, bytes: &[u8]) -> Result<String, SkipReason> {
    let mut cmd = git(root);
    cmd.args(["hash-object", "-w", "--stdin"]);
    let out = checked(
        run_with_input(cmd, bytes, BUDGET, "write file").await,
        "write file",
    )?;
    Ok(out.stdout.trim().to_string())
}

// ── trees ───────────────────────────────────────────────────────────────

/// The paths that differ from tree `from` to tree `to`. A path that is not
/// UTF-8 is left out: it could not be named back to Git.
pub(super) async fn delta(root: &str, from: &str, to: &str) -> Result<Deltas, SkipReason> {
    let out = git_ok(
        root,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            from,
            to,
        ],
        "compare files",
    )
    .await?;
    let fields: Vec<&str> = out.stdout.split('\0').collect();
    let entry = |mode: &str, oid: &str| {
        (mode != "000000").then(|| Entry {
            mode: mode.to_string(),
            oid: oid.to_string(),
        })
    };
    Ok(fields
        .as_chunks::<2>()
        .0
        .iter()
        .filter_map(|[meta, path]| {
            let mut m = meta.strip_prefix(':')?.split(' ');
            let (old_mode, new_mode) = (m.next()?, m.next()?);
            let (old, new) = (m.next()?, m.next()?);
            (!path.contains(char::REPLACEMENT_CHARACTER)).then(|| {
                (
                    path.to_string(),
                    Delta {
                        old: entry(old_mode, old),
                        new: entry(new_mode, new),
                    },
                )
            })
        })
        .collect())
}

/// `tree` with each of `entries` put in, or taken out where it is `None`.
pub(super) async fn with_entries(
    root: &str,
    tree: &str,
    entries: &BTreeMap<String, Option<Entry>>,
) -> Result<String, SkipReason> {
    if entries.is_empty() {
        return Ok(tree.to_string());
    }
    let scratch =
        tempfile::tempdir().map_err(|e| SkipReason::Failed(format!("scratch index: {e}")))?;
    let index = scratch.path().join("index");
    let index = index
        .to_str()
        .ok_or_else(|| SkipReason::Failed("scratch index path is not UTF-8".into()))?;
    with_index(root, index, &["read-tree", tree], "read kept files").await?;
    put_entries(root, index, entries, tree.len()).await?;
    let out = with_index(root, index, &["write-tree"], "write kept files").await?;
    Ok(out.stdout.trim().to_string())
}

/// Put `entries` in the private index at `index`; what goes is taken out
/// first, so a file can take a folder's place. `id_len` is how long this
/// repository's object ids are.
pub(super) async fn put_entries(
    root: &str,
    index: &str,
    entries: &BTreeMap<String, Option<Entry>>,
    id_len: usize,
) -> Result<(), SkipReason> {
    let gone = entries.iter().filter(|(_, e)| e.is_none());
    let mut input: String = gone
        .map(|(path, _)| format!("0 {}\t{path}\0", "0".repeat(id_len)))
        .collect();
    for (path, entry) in entries {
        if let Some(e) = entry {
            input.push_str(&format!("{} {}\t{path}\0", e.mode, e.oid));
        }
    }
    let mut cmd = git(root);
    cmd.args(["update-index", "--replace", "-z", "--index-info"])
        .env("GIT_INDEX_FILE", index);
    checked(
        run_with_input(cmd, input.as_bytes(), BUDGET, "update kept files").await,
        "update kept files",
    )?;
    Ok(())
}

/// `record` brought up to the worktree in `snap`: with no turn under way,
/// what changed since the last is the person's and kept; so is, at any time,
/// a file that only took the base branch's version.
pub(super) async fn settle(
    root: &str,
    mut record: Record,
    snap: &Snapshot,
    base: Option<&str>,
) -> Result<Now, SkipReason> {
    let tree = snap.worktree_tree.clone();
    if !record.open {
        let seen = record.seen.clone();
        let theirs = delta(root, &seen, &tree).await?;
        fold(root, &mut record, &seen, theirs).await?;
        record.seen = tree.clone();
    }
    let mut pending = delta(root, &record.kept, &tree).await?;
    let landed = landed(root, &record, base, &pending).await;
    if !landed.is_empty() {
        record.kept = with_entries(root, &record.kept, &landed).await?;
        pending.retain(|path, _| !landed.contains_key(path));
    }
    let submodule = |e: &Option<Entry>| e.as_ref().is_some_and(|e| e.mode == GITLINK);
    pending.retain(|_, d| !submodule(&d.old) && !submodule(&d.new));
    record.yours.retain(|path| pending.contains_key(path));
    Ok(Now {
        record,
        tree,
        pending,
    })
}

/// The `pending` files that went from the version `base` had where the turn's
/// HEAD forked from it to the one it has now: an agent that merges the base
/// does not hand over everyone else's work. None when that cannot be told.
async fn landed(
    root: &str,
    record: &Record,
    base: Option<&str>,
    pending: &Deltas,
) -> BTreeMap<String, Option<Entry>> {
    let (Some(head), Some(base), false) = (&record.head, base, pending.is_empty()) else {
        return BTreeMap::new();
    };
    let Ok(fork) = git_ok(root, &["merge-base", head, base], "find the base").await else {
        return BTreeMap::new();
    };
    let Ok(theirs) = delta(root, fork.stdout.trim(), base).await else {
        return BTreeMap::new();
    };
    pending
        .iter()
        .filter(|(path, d)| theirs.get(*path) == Some(d))
        .map(|(path, d)| (path.clone(), d.new.clone()))
        .collect()
}

/// Take the person's change `theirs`, made to tree `base`, into the kept
/// files. Where it cannot be merged the kept file stays, and is marked.
async fn fold(
    root: &str,
    record: &mut Record,
    base: &str,
    theirs: Deltas,
) -> Result<(), SkipReason> {
    if theirs.is_empty() {
        return Ok(());
    }
    let differs = delta(root, base, &record.kept).await?;
    let mut entries = BTreeMap::new();
    for (path, change) in theirs {
        let Some(kept) = differs.get(&path).map(|d| d.new.clone()) else {
            entries.insert(path, change.new);
            continue;
        };
        if kept == change.new {
            continue;
        }
        match merge(root, kept.as_ref(), &change).await? {
            Some(merged) => {
                entries.insert(path, Some(merged));
            }
            None => {
                record.yours.insert(path);
            }
        }
    }
    record.kept = with_entries(root, &record.kept, &entries).await?;
    Ok(())
}

/// `kept` with `change` in it, merged by lines; `None` when they clash or are
/// not both text.
async fn merge(
    root: &str,
    kept: Option<&Entry>,
    change: &Delta,
) -> Result<Option<Entry>, SkipReason> {
    let (Some(kept), Some(old), Some(new)) = (kept, &change.old, &change.new) else {
        return Ok(None);
    };
    if ![kept, old, new].iter().all(|e| e.is_text_like()) {
        return Ok(None);
    }
    let scratch =
        tempfile::tempdir().map_err(|e| SkipReason::Failed(format!("scratch files: {e}")))?;
    for (name, entry) in [("kept", kept), ("old", old), ("new", new)] {
        tokio::fs::write(scratch.path().join(name), cat(root, &entry.oid).await?)
            .await
            .map_err(|e| SkipReason::Failed(format!("scratch files: {e}")))?;
    }
    let mut cmd = git(root);
    cmd.args(["merge-file", "-p", "-q"]);
    for name in ["kept", "old", "new"] {
        cmd.arg(scratch.path().join(name));
    }
    let out = run_bytes(cmd, None, BUDGET, "merge file")
        .await
        .map_err(|e| SkipReason::Failed(e.to_string()))?;
    // Above 0 it is the number of clashes; 255 a file that is not text.
    if !out.status.success() {
        return Ok(None);
    }
    let mode = if new.mode == old.mode { kept } else { new }.mode.clone();
    Ok(Some(Entry {
        mode,
        oid: hash(root, &out.stdout).await?,
    }))
}

/// The paths to review now, and which of them hold the person's lines too.
#[cfg(test)]
pub(crate) async fn to_review(root: &Path, id: &str, base: Option<&str>) -> Vec<(String, bool)> {
    let root = review_root(root, id).unwrap();
    let Some(record) = load(root, id).await.unwrap() else {
        return Vec::new();
    };
    let snap = snapshot(root).await.unwrap();
    let now = settle(root, record, &snap, base).await.unwrap();
    now.pending
        .keys()
        .map(|p| (p.clone(), now.record.yours.contains(p)))
        .collect()
}
