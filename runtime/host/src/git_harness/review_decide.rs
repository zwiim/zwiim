//! Listing what is to review, and deciding on it: keep, undo, put back.
//!
//! Keeping moves the kept files to what is on disk; undoing moves the disk
//! back to the kept files. Files are written through Git's own checkout, so
//! filters, modes and links come out as Git would write them; line endings
//! that Git does not store stay as the file on disk has them.
//! The last decision can be taken back: what it replaced is held at
//! `refs/zwiim/reviews/<workspace>/last`.
//!
//! The caller holds the workspace's review ([`crate::review::Reviews::hold`]).

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::checkpoint::{
    checked, commit, delete_refs, git_ok, restore_error, snapshot, with_index, SkipReason, BUDGET,
    RESTORE_BUDGET,
};
use super::error::GitError;
use super::review::{
    cat, delta, hash, joined, load, named_paths, named_trees, put_entries, ref_name, review_root,
    save, settle, tree_of, with_entries, Delta, Deltas, Entry, Now, Record,
};
use super::review_reasons::{self, Reason};
use super::run::{git, run_with_input};
use crate::workspace_diff::{
    ChangeKind, DiffFile, MAX_FILES, MAX_PATCH_BYTES, MAX_PATCH_LINES, WHOLE_CONTEXT,
};

/// One change in a file: whole lines, no context. Each side is its first
/// line, from 1, and how many; with none, the line it comes after.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReviewChange {
    pub old: [usize; 2],
    pub new: [usize; 2],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReviewFile {
    #[serde(flatten)]
    pub file: DiffFile,
    /// How many changes it has; 0 when only the whole file can be decided on.
    pub changes: usize,
    /// The person's own lines are in among the agent's.
    pub yours: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct ReviewList {
    /// Names this very list, both sides of every file: what a decision on all
    /// of it is about.
    pub list_id: String,
    pub files: Vec<ReviewFile>,
    pub truncated: bool,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct ReviewDetail {
    /// Every line of the file, kept against now; `None` when it has no lines
    /// to show, is too large, or has nothing to review.
    pub patch: Option<String>,
    pub changes: Vec<ReviewChange>,
    /// What the agent says of each of `changes`, where it said something.
    pub reasons: Vec<Option<Reason>>,
    /// What the change is between: a decision names them, and is refused
    /// once either is another.
    pub kept_id: Option<String>,
    pub now_id: Option<String>,
    pub yours: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Keep,
    Undo,
}

/// What a decision is on: all of it, a file, or one change of a file.
#[derive(Debug, Clone, Default)]
pub struct Target {
    pub file: Option<String>,
    pub change: Option<ReviewChange>,
    /// The two sides the person saw, kept and now; checked when given.
    pub seen: Option<(Option<String>, Option<String>)>,
    /// With no file: the list the person saw; checked when given.
    pub list_id: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Decided {
    /// Names this decision to [`put_back`].
    pub put_back: String,
    /// Files that were left as they are, and to review.
    pub left: Vec<String>,
}

#[derive(Debug)]
pub enum ReviewError {
    /// The files are not the ones the person decided on.
    Moved,
    Git(GitError),
}

impl From<SkipReason> for ReviewError {
    fn from(reason: SkipReason) -> Self {
        Self::Git(restore_error(reason))
    }
}

type Entries = BTreeMap<String, Option<Entry>>;

/// The name of what is `pending`.
fn list_id(pending: &Deltas) -> String {
    let mut hash = Sha256::new();
    for (path, d) in pending {
        for part in [&d.old, &d.new] {
            let entry = part.as_ref().map(|e| format!("{} {}", e.mode, e.oid));
            hash.update(entry.unwrap_or_default());
            hash.update([0]);
        }
        hash.update(path);
        hash.update([0]);
    }
    format!("{:x}", hash.finalize())
}

/// A file that became a link, or a link a file: only whole can it be decided
/// on, and Git shows it as two changes.
pub(super) fn other_kind(d: &Delta) -> bool {
    matches!((&d.old, &d.new), (Some(a), Some(b)) if a.mode[..3] != b.mode[..3])
}

/// Workspace `id`'s record against the worktree now; `None` before its first
/// turn.
pub(super) async fn now(
    root: &str,
    id: &str,
    base: Option<&str>,
) -> Result<Option<Now>, SkipReason> {
    let Some(record) = load(root, id).await? else {
        return Ok(None);
    };
    let snap = snapshot(root).await?;
    settle(root, record, &snap, base).await.map(Some)
}

/// What is to review in workspace `id`.
pub async fn list(root: &Path, id: &str, base: Option<&str>) -> Result<ReviewList, GitError> {
    let root = review_root(root, id).map_err(restore_error)?;
    listed(root, id, base).await.map_err(restore_error)
}

async fn listed(root: &str, id: &str, base: Option<&str>) -> Result<ReviewList, SkipReason> {
    let Some(now) = now(root, id, base).await?.filter(|n| !n.pending.is_empty()) else {
        return Ok(ReviewList::default());
    };
    let counts = numstat(root, &now).await?;
    let mut files: Vec<ReviewFile> = now
        .pending
        .iter()
        .take(MAX_FILES)
        .map(|(path, d)| {
            let (additions, deletions) = counts.get(path).copied().unwrap_or((None, None));
            let binary = additions.is_none();
            let too_large = additions.unwrap_or(0) + deletions.unwrap_or(0) > MAX_PATCH_LINES;
            ReviewFile {
                file: DiffFile {
                    path: path.clone(),
                    old_path: None,
                    change: match (&d.old, &d.new) {
                        (None, _) => ChangeKind::Added,
                        (_, None) => ChangeKind::Deleted,
                        _ => ChangeKind::Modified,
                    },
                    additions: additions.filter(|_| !too_large),
                    deletions: deletions.filter(|_| !too_large),
                    binary,
                    too_large,
                    untracked: false,
                },
                changes: 0,
                yours: now.record.yours.contains(path),
            }
        })
        .collect();
    let text: Vec<&str> = files
        .iter()
        .filter(|f| !f.file.binary && !f.file.too_large && !other_kind(&now.pending[&f.file.path]))
        .map(|f| f.file.path.as_str())
        .collect();
    let mut changes = count_changes(root, &now, &text).await?;
    for file in &mut files {
        file.changes = changes.remove(&file.file.path).unwrap_or(0);
    }
    Ok(ReviewList {
        list_id: list_id(&now.pending),
        files,
        truncated: now.pending.len() > MAX_FILES,
    })
}

/// File `path` as it is to review.
pub async fn detail(
    root: &Path,
    id: &str,
    base: Option<&str>,
    path: &str,
) -> Result<ReviewDetail, GitError> {
    let root = review_root(root, id).map_err(restore_error)?;
    let read = async {
        let Some(now) = now(root, id, base).await? else {
            return Ok(ReviewDetail::default());
        };
        let Some(d) = now.pending.get(path) else {
            return Ok(ReviewDetail::default());
        };
        let out = diff(root, &now, &[path], WHOLE_CONTEXT).await?;
        let whole = Some(out).filter(|p| p.len() <= MAX_PATCH_BYTES && p.contains("\n@@ "));
        let changes = match &whole {
            Some(_) if !other_kind(d) => changes_of(root, &now, path).await?,
            _ => Vec::new(),
        };
        let reasons = review_reasons::of_changes(root, id, &now, path, &changes).await?;
        Ok(ReviewDetail {
            patch: whole,
            changes,
            reasons,
            kept_id: d.old.as_ref().map(|e| e.oid.clone()),
            now_id: d.new.as_ref().map(|e| e.oid.clone()),
            yours: now.record.yours.contains(path),
        })
    };
    read.await.map_err(restore_error)
}

/// Keep or undo `target`. Nothing is written when it is not what the person
/// saw. A target with nothing left to decide is [`ReviewError::Moved`] too.
pub async fn decide(
    root: &Path,
    id: &str,
    base: Option<&str>,
    target: &Target,
    decision: Decision,
) -> Result<Decided, ReviewError> {
    let root = review_root(root, id)?;
    let was = now(root, id, base).await?.ok_or(ReviewError::Moved)?;
    let picked: Vec<&String> = match &target.file {
        Some(file) => was.pending.keys().filter(|p| *p == file).collect(),
        None => was.pending.keys().collect(),
    };
    let listed = |id: &String| target.file.is_some() || *id == list_id(&was.pending);
    if picked.is_empty() || !target.list_id.as_ref().is_none_or(listed) {
        return Err(ReviewError::Moved);
    }
    // Each path as this leaves it, in the kept files or on disk.
    let mut entries = Entries::new();
    for path in picked {
        let d = &was.pending[path];
        let id_of = |e: &Option<Entry>| e.as_ref().map(|e| e.oid.clone());
        let sides = (id_of(&d.old), id_of(&d.new));
        if target.seen.as_ref().is_some_and(|seen| *seen != sides) {
            return Err(ReviewError::Moved);
        }
        let entry = match &target.change {
            None if decision == Decision::Keep => d.new.clone(),
            None => d.old.clone(),
            Some(change) => {
                if !changes_of(root, &was, path).await?.contains(change) {
                    return Err(ReviewError::Moved);
                }
                splice(root, &d.old, &d.new, change, decision).await?
            }
        };
        entries.insert(path.clone(), entry);
    }

    let mut record = was.record.clone();
    if decision == Decision::Keep {
        record.kept = with_entries(root, &record.kept, &entries).await?;
        let put_back = remember(root, id, &was, &record.kept, &was.tree, entries.keys()).await?;
        save(root, id, &record).await?;
        return Ok(Decided {
            put_back,
            left: Vec::new(),
        });
    }
    // Held before the first file is written: whatever stops this halfway,
    // what it took away is not gone.
    let meant = with_entries(root, &was.tree, &entries).await?;
    remember(root, id, &was, &record.kept, &meant, entries.keys()).await?;
    let written = write_out(root, &was.tree, &was.pending, &entries).await;
    let after = snapshot(root).await?.worktree_tree;
    let mut touched = delta(root, &was.tree, &after).await?;
    touched.retain(|path, _| entries.contains_key(path));
    let missed = delta(root, &meant, &after).await?;
    let left: Vec<String> = entries
        .keys()
        .filter(|p| missed.contains_key(*p))
        .cloned()
        .collect();
    if left.len() == entries.len() && touched.is_empty() {
        delete_refs(root, &[ref_name(id, "last")]).await;
        return Err(match written {
            Err(reason) => reason.into(),
            Ok(()) => ReviewError::Moved,
        });
    }
    // Changed by someone else at that moment, a file is not this decision's.
    let ours = entries
        .keys()
        .filter(|p| !missed.contains_key(*p) || written.is_err());
    let put_back = remember(root, id, &was, &record.kept, &after, ours).await?;
    if !record.open {
        record.seen = after;
    }
    save(root, id, &record).await?;
    Ok(Decided { put_back, left })
}

/// Take back the decision `put_back` names, when it is the last one and none
/// of its files has changed since.
pub async fn put_back(
    root: &Path,
    id: &str,
    base: Option<&str>,
    put_back: &str,
) -> Result<(), ReviewError> {
    let root = review_root(root, id)?;
    let last = ref_name(id, "last");
    let out = git_ok(
        root,
        &["for-each-ref", "--format=%(objectname)", &last],
        "read review",
    )
    .await?;
    if out.stdout.trim() != put_back || put_back.is_empty() {
        return Err(ReviewError::Moved);
    }
    let parts = named_trees(root, put_back).await?;
    let part = |name: &str| parts.get(name).cloned().ok_or(ReviewError::Moved);
    let paths = named_paths(&cat(root, &part("paths")?).await?);
    let yours = named_paths(&cat(root, &part("yours")?).await?);
    let (kept_was, kept_after) = (part("kept")?, part("kept_after")?);
    let (disk_was, disk_after) = (part("disk")?, part("disk_after")?);

    let current = now(root, id, base).await?.ok_or(ReviewError::Moved)?;
    let mut record: Record = current.record;
    for (from, to) in [(&kept_after, &record.kept), (&disk_after, &current.tree)] {
        let moved = delta(root, from, to).await?;
        if paths.iter().any(|p| moved.contains_key(p)) {
            return Err(ReviewError::Moved);
        }
    }
    let back = |d: Deltas| -> Entries {
        d.into_iter()
            .filter(|(path, _)| paths.contains(path))
            .map(|(path, d)| (path, d.new))
            .collect()
    };
    let kept = back(delta(root, &kept_after, &kept_was).await?);
    let disk = back(delta(root, &disk_after, &disk_was).await?);
    record.kept = with_entries(root, &record.kept, &kept).await?;
    // Decided on, a file was not to review, and so not marked any more.
    record.yours.extend(yours.intersection(&paths).cloned());
    if !disk.is_empty() {
        let meant = with_entries(root, &current.tree, &disk).await?;
        let written = write_out(root, &current.tree, &current.pending, &disk).await;
        let after = snapshot(root).await?.worktree_tree;
        let missed = delta(root, &meant, &after).await?;
        if !record.open {
            record.seen = after;
        }
        if disk.keys().any(|p| missed.contains_key(p)) {
            // What came back is to review again; the rest is still held.
            save(root, id, &record).await?;
            written?;
            return Err(ReviewError::Moved);
        }
    }
    save(root, id, &record).await?;
    delete_refs(root, &[last]).await;
    Ok(())
}

/// Hold what a decision replaces, over the one held before.
async fn remember(
    root: &str,
    id: &str,
    was: &Now,
    kept_after: &str,
    disk_after: &str,
    paths: impl Iterator<Item = &String>,
) -> Result<String, SkipReason> {
    let paths = hash(root, joined(paths).as_bytes()).await?;
    let yours = hash(root, joined(was.record.yours.iter()).as_bytes()).await?;
    let tree = tree_of(
        root,
        &[
            ("disk", "tree", &was.tree),
            ("disk_after", "tree", disk_after),
            ("kept", "tree", &was.record.kept),
            ("kept_after", "tree", kept_after),
            ("paths", "blob", &paths),
            ("yours", "blob", &yours),
        ],
    )
    .await?;
    // Two decisions alike in one second must not share a name.
    let trailers = format!(
        "Zwiim-Workspace: {id}\nZwiim-Decision: {}\n",
        uuid::Uuid::new_v4()
    );
    let oid = commit(
        root,
        &tree,
        &format!("zwiim review decision {id}"),
        &trailers,
    )
    .await?;
    git_ok(
        root,
        &["update-ref", &ref_name(id, "last"), &oid],
        "store review",
    )
    .await?;
    Ok(oid)
}

/// Write `entries` to the worktree at `root`, taking out those that are
/// `None`, where it still is as in tree `expected`. A file that is not, that
/// something else stands in the way of, or that Git cannot write, is left;
/// the caller looks at what came of it.
///
/// Each file is made beside the repository first and then moved to its
/// place, so a filter that fails, or a stop halfway, never leaves one gone or
/// half written.
async fn write_out(
    root: &str,
    expected: &str,
    pending: &Deltas,
    entries: &Entries,
) -> Result<(), SkipReason> {
    let failed = |e: std::io::Error| SkipReason::Failed(format!("write files: {e}"));
    let git_dir = git_ok(root, &["rev-parse", "--absolute-git-dir"], "locate git dir").await?;
    let scratch = tempfile::Builder::new()
        .prefix("zwiim-review-")
        .tempdir_in(git_dir.stdout.trim())
        .map_err(failed)?;
    let made = scratch.path().join("files");
    std::fs::create_dir(&made).map_err(failed)?;
    let dir = Path::new(root);
    let writes: Entries = entries
        .iter()
        .filter(|(_, e)| e.is_some())
        .map(|(p, e)| (p.clone(), e.clone()))
        .collect();
    if !writes.is_empty() {
        let index = scratch.path().join("index");
        let index = index
            .to_str()
            .ok_or_else(|| SkipReason::Failed("scratch index path is not UTF-8".into()))?;
        let prefix = format!("--prefix={}/", made.display());
        with_index(root, index, &["read-tree", "--empty"], "write files").await?;
        put_entries(root, index, &writes, 0).await?;
        let make = |paths: String| {
            let mut cmd = git(root);
            cmd.args(["checkout-index", "-f", "-z", &prefix, "--stdin"])
                .env("GIT_INDEX_FILE", index);
            async move {
                checked(
                    run_with_input(cmd, paths.as_bytes(), RESTORE_BUDGET, "write files").await,
                    "write files",
                )
            }
        };
        let all: String = writes.keys().map(|p| format!("{p}\0")).collect();
        if make(all).await.is_err() {
            // One that fails ends Git's run: the rest, one by one.
            for path in writes.keys() {
                if std::fs::symlink_metadata(made.join(path)).is_err() {
                    let _ = make(format!("{path}\0")).await;
                }
            }
        }
    }
    for (path, entry) in &writes {
        if let Some(entry) = entry {
            let _ = keep_endings(
                root,
                expected,
                path,
                entry,
                &made.join(path),
                &dir.join(path),
            )
            .await;
        }
    }
    // Everything is ready: from this look to the last move is a moment.
    let meanwhile = delta(root, expected, &snapshot(root).await?.worktree_tree).await?;
    let twin = twins(pending, entries);
    let same = |path: &str| !meanwhile.contains_key(path) && !twin.contains(path);
    for (path, _) in entries.iter().filter(|(p, e)| e.is_none() && same(p)) {
        let _ = remove(dir, path);
    }
    for path in writes.keys().filter(|p| same(p) && clear(dir, p)) {
        let _ = place(&made.join(path), &dir.join(path));
    }
    Ok(())
}

/// What Git writes to disk may have other line endings than the file it takes
/// the place of (`text=auto`, `core.autocrlf`): Git does not store which it
/// had. Give `made`, which is to be `entry` at `path`, those of `disk`, the
/// file there now, on every line the two share.
///
/// Only where line endings are all that Git changed in that file, in tree
/// `expected`, and only when Git then stores the very same `entry`.
async fn keep_endings(
    root: &str,
    expected: &str,
    path: &str,
    entry: &Entry,
    made: &Path,
    disk: &Path,
) -> Result<(), SkipReason> {
    let failed = |e: std::io::Error| SkipReason::Failed(format!("write files: {e}"));
    let is_file = |p: &Path| std::fs::symlink_metadata(p).is_ok_and(|m| m.is_file());
    if !is_file(made) || !is_file(disk) {
        return Ok(());
    }
    let (new, old) = (
        std::fs::read(made).map_err(failed)?,
        std::fs::read(disk).map_err(failed)?,
    );
    let windows = |bytes: &[u8]| bytes.windows(2).any(|w| w == b"\r\n");
    if !windows(&new) && !windows(&old) {
        return Ok(());
    }
    let was = cat(root, &format!("{expected}:{path}")).await?;
    let stored = cat(root, &entry.oid).await?;
    let out = if was == old {
        // Git keeps this file as it is on disk.
        stored
    } else if was == unix(&old) {
        let changes = git_ok(
            root,
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--inter-hunk-context=0",
                "-U0",
                &format!("{expected}:{path}"),
                &entry.oid,
            ],
            "compare files",
        )
        .await?;
        let changes: Vec<ReviewChange> = changes.stdout.lines().filter_map(hunk).collect();
        with_endings_of(&old, &stored, &changes)
    } else {
        return Ok(());
    };
    if out == new {
        return Ok(());
    }
    let mut cmd = git(root);
    cmd.args(["hash-object", "--stdin", &format!("--path={path}")]);
    let oid = checked(
        run_with_input(cmd, &out, BUDGET, "check file").await,
        "check file",
    )?;
    if oid.stdout.trim() == entry.oid {
        std::fs::write(made, out).map_err(failed)?;
    }
    Ok(())
}

/// `text` with "\n" for each "\r\n".
fn unix(text: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    for line in text.split_inclusive(|b| *b == b'\n') {
        match line.strip_suffix(b"\r\n") {
            Some(line) => out.extend([line, b"\n"].concat()),
            None => out.extend(line),
        }
    }
    out
}

/// `new`, which differs from `old` in `changes` and in line endings: the
/// lines outside them as `old` has them, and those in them ending as most of
/// `old` does.
fn with_endings_of(old: &[u8], new: &[u8], changes: &[ReviewChange]) -> Vec<u8> {
    let old: Vec<&[u8]> = old.split_inclusive(|b| *b == b'\n').collect();
    let new: Vec<&[u8]> = new.split_inclusive(|b| *b == b'\n').collect();
    let windows = old.iter().filter(|l| l.ends_with(b"\r\n")).count() * 2 >= old.len();
    let mut out = Vec::new();
    let mut at = 0;
    for change in changes {
        let (gone, come) = (range(change.old, old.len()), range(change.new, new.len()));
        out.extend(old[at.min(gone.start)..gone.start].concat());
        for line in &new[come] {
            match line
                .strip_suffix(b"\n")
                .filter(|l| windows && !l.ends_with(b"\r"))
            {
                Some(text) => out.extend([text, b"\r\n"].concat()),
                None => out.extend(*line),
            }
        }
        at = gone.end;
    }
    out.extend(old[at..].concat());
    out
}

/// One side of a change as indices into its `len` lines.
fn range([start, count]: [usize; 2], len: usize) -> std::ops::Range<usize> {
    let start = if count == 0 {
        start
    } else {
        start.saturating_sub(1)
    };
    let start = start.min(len);
    start..(start + count).min(len)
}

/// Move `made` to `to`, in one step wherever they are.
fn place(made: &Path, to: &Path) -> std::io::Result<()> {
    let folder = to.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::symlink_metadata(made)?;
    std::fs::create_dir_all(folder)?;
    match std::fs::rename(made, to) {
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {
            // The repository is on another disk: a copy beside it, then a move.
            let beside = tempfile::Builder::new()
                .prefix(".zwiim-edit-")
                .suffix(".tmp")
                .tempdir_in(folder)?;
            let copy = beside.path().join("file");
            if std::fs::symlink_metadata(made)?.is_symlink() {
                #[cfg(unix)]
                std::os::unix::fs::symlink(std::fs::read_link(made)?, &copy)?;
                #[cfg(not(unix))]
                return Err(e);
            } else {
                std::fs::copy(made, &copy)?;
            }
            std::fs::rename(copy, to)
        }
        done => done,
    }
}

/// Nothing but a file or link stands where `path` goes, and only folders on
/// the way: Git would take away whatever else is there, known to it or not.
fn clear(dir: &Path, path: &str) -> bool {
    let is_dir = |p: &Path| std::fs::symlink_metadata(p).ok().map(|m| m.is_dir());
    let full = dir.join(path);
    is_dir(&full) != Some(true)
        && full
            .ancestors()
            .skip(1)
            .take_while(|p| *p != dir)
            .all(|p| is_dir(p) != Some(false))
}

/// The paths of `entries` that differ only in case from another one that is
/// pending and not decided on with them: on many disks they are one file.
fn twins(pending: &Deltas, entries: &Entries) -> BTreeSet<String> {
    let others: BTreeSet<String> = pending
        .keys()
        .filter(|p| !entries.contains_key(*p))
        .map(|p| p.to_lowercase())
        .collect();
    entries
        .keys()
        .filter(|p| others.contains(&p.to_lowercase()))
        .cloned()
        .collect()
}

/// Remove file or link `path` under `dir`, and the folders it leaves empty.
fn remove(dir: &Path, path: &str) -> std::io::Result<()> {
    let full = dir.join(path);
    match std::fs::remove_file(&full) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let mut parent = full.parent();
    while let Some(p) = parent.filter(|p| *p != dir && p.starts_with(dir)) {
        // Fails on one that is not empty, which ends it.
        if std::fs::remove_dir(p).is_err() {
            break;
        }
        parent = p.parent();
    }
    Ok(())
}

/// The file with only `change` decided: the kept one with it in, or the one
/// on disk with it out.
async fn splice(
    root: &str,
    kept: &Option<Entry>,
    disk: &Option<Entry>,
    change: &ReviewChange,
    decision: Decision,
) -> Result<Option<Entry>, SkipReason> {
    let (onto, from, at, take) = match decision {
        Decision::Keep => (kept, disk, change.old, change.new),
        Decision::Undo => (disk, kept, change.new, change.old),
    };
    let read = |e: &Option<Entry>| {
        let oid = e.as_ref().map(|e| e.oid.clone());
        async move {
            match oid {
                Some(oid) => cat(root, &oid).await,
                None => Ok(Vec::new()),
            }
        }
    };
    let (onto_bytes, from_bytes) = (read(onto).await?, read(from).await?);
    let mut lines: Vec<&[u8]> = onto_bytes.split_inclusive(|b| *b == b'\n').collect();
    let source: Vec<&[u8]> = from_bytes.split_inclusive(|b| *b == b'\n').collect();
    let taken = source[range(take, source.len())].to_vec();
    let place = range(at, lines.len());
    lines.splice(place, taken);
    let bytes = lines.concat();
    // The last change of a file that is not there on the other side.
    if bytes == from_bytes {
        return Ok(from.clone());
    }
    let Some(mode) = onto.as_ref().or(from.as_ref()).map(|e| e.mode.clone()) else {
        return Ok(None);
    };
    Ok(Some(Entry {
        mode,
        oid: hash(root, &bytes).await?,
    }))
}

// ── reading the difference ──────────────────────────────────────────────

/// `paths` kept against now, as a patch with `context`. One command for the
/// patch the person sees and the changes a decision names, so they agree.
pub(super) async fn diff(
    root: &str,
    now: &Now,
    paths: &[&str],
    context: &str,
) -> Result<String, SkipReason> {
    let specs: Vec<String> = paths.iter().map(|p| format!(":(literal){p}")).collect();
    let mut args = vec![
        "diff-tree",
        "-r",
        "-p",
        "--no-renames",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--inter-hunk-context=0",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        context,
        &now.record.kept,
        &now.tree,
        "--",
    ];
    args.extend(specs.iter().map(String::as_str));
    Ok(git_ok(root, &args, "compare files").await?.stdout)
}

async fn changes_of(root: &str, now: &Now, path: &str) -> Result<Vec<ReviewChange>, SkipReason> {
    let patch = diff(root, now, &[path], "-U0").await?;
    Ok(patch.lines().filter_map(hunk).collect())
}

/// How many paths one comparison names: a command line has an end.
const PATHS_AT_ONCE: usize = 200;

async fn count_changes(
    root: &str,
    now: &Now,
    paths: &[&str],
) -> Result<BTreeMap<String, usize>, SkipReason> {
    let mut counts = BTreeMap::new();
    for some in paths.chunks(PATHS_AT_ONCE) {
        let patch = diff(root, now, some, "-U0").await?;
        // One section a file, in the order of the paths, which is Git's own.
        let mut at = some.iter();
        let mut path: Option<&&str> = None;
        for line in patch.lines() {
            if line.starts_with("diff --git ") {
                path = at.next();
            } else if hunk(line).is_some() {
                if let Some(path) = path {
                    *counts.entry(path.to_string()).or_insert(0) += 1;
                }
            }
        }
    }
    Ok(counts)
}

/// `@@ -a,b +c,d @@`. Every line of a file in a patch starts with a sign, so
/// none reads as one.
pub(super) fn hunk(line: &str) -> Option<ReviewChange> {
    let (ranges, _) = line.strip_prefix("@@ -")?.split_once(" @@")?;
    let (old, new) = ranges.split_once(" +")?;
    let side = |s: &str| -> Option<[usize; 2]> {
        let (start, count) = s.split_once(',').unwrap_or((s, "1"));
        Some([start.parse().ok()?, count.parse().ok()?])
    };
    Some(ReviewChange {
        old: side(old)?,
        new: side(new)?,
    })
}

type Counts = BTreeMap<String, (Option<u64>, Option<u64>)>;

/// Lines added and removed, by path; `None` for a file that is not text.
async fn numstat(root: &str, now: &Now) -> Result<Counts, SkipReason> {
    let out = git_ok(
        root,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--numstat",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            &now.record.kept,
            &now.tree,
        ],
        "count changes",
    )
    .await?;
    Ok(out
        .stdout
        .split('\0')
        .filter_map(|line| {
            let mut cols = line.splitn(3, '\t');
            let (added, removed) = (cols.next()?, cols.next()?);
            Some((
                cols.next()?.to_string(),
                (added.parse().ok(), removed.parse().ok()),
            ))
        })
        .collect())
}
