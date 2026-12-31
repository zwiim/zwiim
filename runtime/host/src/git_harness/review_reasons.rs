//! What an agent says of its changes that are to review: what each does, and
//! why it was made that way.
//!
//! The words are kept beside the review, as one JSON blob named by
//! `refs/zwiim/reviews/<workspace>/reasons`, and go with it. They hang on the
//! text of a change, not on its line numbers: as the changes around it are
//! kept or undone it stays the same change, and one put back has its words
//! again. They are the agent's claim and decide nothing.
//!
//! The caller holds the workspace's review ([`crate::review::Reviews::hold`])
//! to write them; reading takes no lock.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::checkpoint::{git_ok, SkipReason};
use super::review::{cat, hash, named_trees, rebased, ref_name, review_root, Now};
use super::review_decide::{diff, hunk, now, other_kind, ReviewChange};
use crate::constants::{MAX_EXPLANATIONS, REASON_CHARS, REASON_WHAT_CHARS};

/// The most lines of a change it is known by.
const MAX_MARKS: usize = 400;

/// Before the mark of a line without a word in it, like `}`: two changes that
/// share only those have nothing in common.
const PLAIN: &str = "~";

/// What an agent says of some of its changes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Explanation {
    /// Relative to the workspace.
    pub file: String,
    /// A few words from a changed line, for the changes that have them; every
    /// change of the file without.
    #[serde(default)]
    pub near: Option<String>,
    #[serde(flatten)]
    pub words: Words,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Words {
    pub what: String,
    #[serde(default)]
    pub why: Option<String>,
    /// The way it did not take, and why not.
    #[serde(default)]
    pub instead_of: Option<String>,
    /// What it is unsure of, or left undone.
    #[serde(default)]
    pub look_at: Option<String>,
}

impl Explanation {
    /// The line it is near; empty without one.
    fn line(&self) -> String {
        let lines = self.near.as_deref().unwrap_or_default().lines();
        lines
            .map(one_line)
            .find(|l| !l.is_empty())
            .unwrap_or_default()
    }
}

impl Words {
    /// One line each, cut to what the person is shown.
    fn tidy(self) -> Self {
        let cut = |text: String, most: usize| {
            let line = one_line(&text);
            if line.chars().count() <= most {
                return line;
            }
            let kept: String = line.chars().take(most - 1).collect();
            // At a word's end, unless that leaves half of it.
            let end = kept
                .rfind(' ')
                .filter(|end| *end * 2 > kept.len())
                .unwrap_or(kept.len());
            format!("{}…", kept[..end].trim_end_matches([' ', ',', ';', ':']))
        };
        let part =
            |text: Option<String>| text.map(|t| cut(t, REASON_CHARS)).filter(|t| !t.is_empty());
        Self {
            what: cut(self.what, REASON_WHAT_CHARS),
            why: part(self.why),
            instead_of: part(self.instead_of),
            look_at: part(self.look_at),
        }
    }
}

/// What is said of one change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reason {
    /// Who said it: an agent's id.
    pub agent: String,
    #[serde(flatten)]
    pub words: Words,
    /// The change was edited after it was said.
    pub edited: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Explained {
    /// Changes that have their words now.
    pub recorded: usize,
    /// What was said of no change that is there: its place in the call.
    pub missed: Vec<usize>,
}

/// Words, and the change they are of.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Said {
    file: String,
    marks: Vec<String>,
    /// Its first line then, to tell alike changes apart.
    at: usize,
    agent: String,
    words: Words,
}

/// A change with its text.
struct Changed {
    at: usize,
    /// Each changed line, its sign first.
    lines: Vec<String>,
    marks: Vec<String>,
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Keep what `agent` says of its changes in workspace `id`, over what was
/// said of them before.
pub async fn explain(
    root: &Path,
    id: &str,
    base: Option<&str>,
    agent: &str,
    said: &[Explanation],
) -> Result<Explained, SkipReason> {
    let root = review_root(root, id)?;
    let mut done = Explained::default();
    let Some(now) = now(root, id, base).await? else {
        done.missed = (0..said.len()).collect();
        return Ok(done);
    };
    let mut all = load(root, id).await?;
    // What the last decision was on can still be put back, with its words.
    let held = last_paths(root, id).await?;
    all.retain(|s| now.pending.contains_key(&s.file) || held.contains(&s.file));

    let (said, empty): (Vec<_>, Vec<_>) = said
        .iter()
        .enumerate()
        .partition(|(n, e)| *n < MAX_EXPLANATIONS && !e.words.what.trim().is_empty());
    done.missed.extend(empty.into_iter().map(|(n, _)| n));
    let mut files: Vec<&str> = said.iter().map(|(_, e)| e.file.as_str()).collect();
    files.sort_unstable();
    files.dedup();
    for file in files {
        let changes = changed(root, &now, file).await?;
        let (mut near, whole): (Vec<_>, Vec<_>) = said
            .iter()
            .copied()
            .filter(|(_, e)| e.file == file)
            .partition(|(_, e)| !e.line().is_empty());
        let (old, others): (Vec<Said>, Vec<Said>) = all.into_iter().partition(|s| s.file == file);
        all = others;
        let before = matched(&old, &changes);

        let mut words: Vec<Option<&Words>> = vec![None; changes.len()];
        let mut placed = vec![false; said.len() + done.missed.len()];
        near = place(&changes, near, &mut words, &mut placed);
        // What is said of the whole file is said of what has no words yet.
        for (n, e) in &whole {
            placed[*n] = !changes.is_empty();
            for (k, words) in words.iter_mut().enumerate() {
                if words.is_none() && !matches!(before[k], Some((_, false))) {
                    *words = Some(&e.words);
                }
            }
        }
        // Said of a line that is not there, of a file with one change: that.
        if let ([(n, e)], [None]) = (near.as_slice(), words.as_slice()) {
            words[0] = Some(&e.words);
            placed[*n] = true;
        }
        let of_file = said.iter().filter(|(_, e)| e.file == file);
        done.missed
            .extend(of_file.map(|(n, _)| *n).filter(|n| !placed[*n]));

        let spoken: BTreeSet<usize> = (0..changes.len()).filter(|k| words[*k].is_some()).collect();
        let kept: BTreeSet<usize> = (0..changes.len())
            .filter(|k| !spoken.contains(k))
            .filter_map(|k| before[k].map(|(n, _)| n))
            .collect();
        let replaced: BTreeSet<usize> = spoken
            .iter()
            .filter_map(|k| before[*k].map(|(n, _)| n))
            .collect();
        all.extend(old.into_iter().enumerate().filter_map(|(n, s)| {
            let stays = kept.contains(&n) || (held.contains(file) && !replaced.contains(&n));
            stays.then_some(s)
        }));
        for (change, words) in changes.into_iter().zip(words) {
            let Some(words) = words else { continue };
            done.recorded += 1;
            all.push(Said {
                file: file.to_string(),
                marks: change.marks,
                at: change.at,
                agent: agent.to_string(),
                words: words.clone().tidy(),
            });
        }
    }
    done.missed.sort_unstable();
    if done.recorded > 0 {
        save(root, id, &all).await?;
    }
    Ok(done)
}

/// Give each of `said` the changes that have its line, the plainest first:
/// one that fits a single change is not kept from it by one that fits many.
/// Alike entries take alike changes in turn, the last of them the rest.
/// What found no line at all comes back.
fn place<'a>(
    changes: &[Changed],
    said: Vec<(usize, &'a Explanation)>,
    words: &mut [Option<&'a Words>],
    placed: &mut [bool],
) -> Vec<(usize, &'a Explanation)> {
    let fits = |e: &Explanation| -> Vec<usize> {
        let near = e.line();
        let those = |has: fn(&str, &str) -> bool| -> Vec<usize> {
            (0..changes.len())
                .filter(|k| changes[*k].has(|line| has(line, &near)))
                .collect()
        };
        // A whole line before a part of one.
        let whole = those(|line, near| line == near);
        if whole.is_empty() {
            those(|line, near| line.contains(near))
        } else {
            whole
        }
    };
    let mut lost = Vec::new();
    let mut alike: BTreeMap<(usize, Vec<usize>), Vec<(usize, &Explanation)>> = BTreeMap::new();
    for (n, e) in said {
        match fits(e) {
            found if found.is_empty() => lost.push((n, e)),
            found => alike.entry((found.len(), found)).or_default().push((n, e)),
        }
    }
    for ((_, found), entries) in alike {
        let mut free = found
            .into_iter()
            .filter(|k| words[*k].is_none())
            .collect::<Vec<_>>()
            .into_iter();
        let last = entries.len() - 1;
        for (i, (n, e)) in entries.into_iter().enumerate() {
            let take = if i == last { usize::MAX } else { 1 };
            for k in free.by_ref().take(take) {
                words[k] = Some(&e.words);
                placed[n] = true;
            }
        }
    }
    lost
}

/// `from`, a file or a folder, is `to` now: what was said goes with it.
pub(super) async fn renamed(root: &str, id: &str, from: &str, to: &str) -> Result<(), SkipReason> {
    let mut all = load(root, id).await?;
    let mut moved = false;
    for s in &mut all {
        if let Some(now) = rebased(&s.file, from, to) {
            s.file = now;
            moved = true;
        }
    }
    if moved {
        save(root, id, &all).await?;
    }
    Ok(())
}

/// What is said of each of `path`'s `changes`, in their order.
pub(super) async fn of_changes(
    root: &str,
    id: &str,
    now: &Now,
    path: &str,
    changes: &[ReviewChange],
) -> Result<Vec<Option<Reason>>, SkipReason> {
    let mut all = load(root, id).await?;
    all.retain(|s| s.file == path);
    if all.is_empty() || changes.is_empty() {
        return Ok(vec![None; changes.len()]);
    }
    let there = changed(root, now, path).await?;
    let mut reasons: Vec<Option<Reason>> = matched(&all, &there)
        .into_iter()
        .map(|found| {
            found.map(|(n, edited)| Reason {
                agent: all[n].agent.clone(),
                words: all[n].words.clone(),
                edited,
            })
        })
        .collect();
    reasons.resize(changes.len(), None);
    Ok(reasons)
}

impl Changed {
    fn has(&self, is: impl Fn(&str) -> bool) -> bool {
        self.lines.iter().any(|l| is(&one_line(&l[1..])))
    }
}

/// The changes of `path`, with what they are known by.
async fn changed(root: &str, now: &Now, path: &str) -> Result<Vec<Changed>, SkipReason> {
    if now.pending.get(path).is_none_or(other_kind) {
        return Ok(Vec::new());
    }
    let patch = diff(root, now, &[path], "-U0").await?;
    let mut out: Vec<Changed> = Vec::new();
    for line in patch.lines() {
        if let Some(change) = hunk(line) {
            out.push(Changed {
                at: change.new[0],
                lines: Vec::new(),
                marks: Vec::new(),
            });
        } else if let (Some(last), true) = (out.last_mut(), line.starts_with(['+', '-'])) {
            last.lines.push(line.to_string());
        }
    }
    for change in &mut out {
        let mark = |line: &String| {
            let text = format!("{}{}", &line[..1], line[1..].trim());
            let plain = !text.contains(char::is_alphanumeric);
            format!(
                "{}{}",
                if plain { PLAIN } else { "" },
                &format!("{:x}", Sha256::digest(text))[..12]
            )
        };
        let told = change.lines.iter().filter(|l| !l[1..].trim().is_empty());
        change.marks = told.take(MAX_MARKS).map(mark).collect();
        // Blank lines only: known by how many.
        if change.marks.is_empty() {
            change.marks = change.lines.iter().take(MAX_MARKS).map(mark).collect();
        }
    }
    Ok(out)
}

/// For each change, which of `said` is of it, and whether it was edited
/// since. Each is said of one change.
fn matched(said: &[Said], changes: &[Changed]) -> Vec<Option<(usize, bool)>> {
    let mut found: Vec<Option<(usize, bool)>> = vec![None; changes.len()];
    let mut pairs: Vec<(bool, usize, usize, usize, usize)> = Vec::new();
    for (k, change) in changes.iter().enumerate() {
        for (n, s) in said.iter().enumerate() {
            let edited = s.marks != change.marks;
            let (was, is) = (telling(&s.marks), telling(&change.marks));
            let shared = shared(&was, &is);
            if edited && shared * 2 <= was.len().max(is.len()) {
                continue;
            }
            // The same text first, then the most alike, then the nearest.
            pairs.push((edited, usize::MAX - shared, s.at.abs_diff(change.at), k, n));
        }
    }
    pairs.sort_unstable();
    let mut used = vec![false; said.len()];
    for (edited, _, _, k, n) in pairs {
        if found[k].is_none() && !used[n] {
            found[k] = Some((n, edited));
            used[n] = true;
        }
    }
    found
}

/// The marks of lines with a word in them.
fn telling(marks: &[String]) -> Vec<&String> {
    marks.iter().filter(|m| !m.starts_with(PLAIN)).collect()
}

/// How many lines two changes have in common.
fn shared(a: &[&String], b: &[&String]) -> usize {
    let mut left = b.to_vec();
    a.iter()
        .filter(|mark| {
            let at = left.iter().position(|m| m == *mark);
            at.map(|at| left.swap_remove(at)).is_some()
        })
        .count()
}

/// The files the last decision was on, which can be put back.
async fn last_paths(root: &str, id: &str) -> Result<BTreeSet<String>, SkipReason> {
    let name = ref_name(id, "last");
    let out = git_ok(
        root,
        &["for-each-ref", "--format=%(objectname)", &name],
        "read review",
    )
    .await?;
    let oid = out.stdout.trim();
    if oid.is_empty() {
        return Ok(BTreeSet::new());
    }
    let parts = named_trees(root, oid).await?;
    let Some(paths) = parts.get("paths") else {
        return Ok(BTreeSet::new());
    };
    let paths = cat(root, paths).await?;
    let paths = String::from_utf8_lossy(&paths);
    Ok(paths
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .collect())
}

async fn load(root: &str, id: &str) -> Result<Vec<Said>, SkipReason> {
    let name = ref_name(id, "reasons");
    let out = git_ok(
        root,
        &["for-each-ref", "--format=%(objectname)", &name],
        "read reasons",
    )
    .await?;
    let oid = out.stdout.trim();
    if oid.is_empty() {
        return Ok(Vec::new());
    }
    // Written by another version, say: words that cannot be read are none.
    Ok(serde_json::from_slice(&cat(root, oid).await?).unwrap_or_default())
}

async fn save(root: &str, id: &str, all: &[Said]) -> Result<(), SkipReason> {
    let json =
        serde_json::to_vec(all).map_err(|e| SkipReason::Failed(format!("write reasons: {e}")))?;
    let oid = hash(root, &json).await?;
    git_ok(
        root,
        &["update-ref", &ref_name(id, "reasons"), &oid],
        "store reasons",
    )
    .await?;
    Ok(())
}
