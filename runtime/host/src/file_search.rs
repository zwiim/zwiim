//! Workspace files as the Files panel lists and finds them: the ignore and
//! hidden rules `workspace.tree` applies, file name search (`files.find`) and
//! content search (`files.search`).
//!
//! Every walk starts inside the workspace and never follows a symlink, so a
//! link can't lead a search outside the root or into a hidden file it doesn't
//! name (the reason `files.download` has `guard_hidden`). Find and search are
//! bounded: a result cap, a time limit, a cap on entries visited and, for
//! search, on bytes read; large and binary files are skipped. A newer call with
//! the same `query_id`, or the caller going away, stops the one running.

use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use ignore::WalkBuilder;
use serde::Serialize;

use crate::app_error::AppCommandError;
use crate::commands::folders::{self as folder_commands, FileTreeNode, FILE_TREE_IGNORED_DIRS};

/// Results one `files.find` returns unless it asks for fewer.
pub const FIND_LIMIT: usize = 200;
/// Matches one `files.search` returns unless it asks for fewer.
pub const SEARCH_LIMIT: usize = 200;
/// The most either returns, whatever it asks for.
pub const RESULT_LIMIT_MAX: usize = 1000;
/// How long one find or search may walk.
pub const WALK_TIME: Duration = Duration::from_secs(3);
/// Entries one walk may visit.
pub const WALK_ENTRIES_MAX: usize = 200_000;
/// Files larger than this are not searched.
pub const SEARCH_FILE_MAX_BYTES: u64 = 1024 * 1024;
/// Bytes one search may read in all.
pub const SEARCH_BYTES_MAX: u64 = 64 * 1024 * 1024;
/// Matches one file may give, so one noisy file can't fill the results.
pub const SEARCH_FILE_MATCHES_MAX: usize = 50;
/// Characters of a matching line returned around the match.
pub const SEARCH_LINE_CHARS: usize = 240;
/// A file with a NUL in its first bytes is binary.
const BINARY_SNIFF_BYTES: usize = 8 * 1024;
/// Find gathers this many matches before ranking, then stops.
const FIND_GATHER_MAX: usize = 5_000;

/// Which entries a listing includes beyond the default. Dotfiles are hidden;
/// what `.gitignore` (or `.ignore`, or `.git/info/exclude`) names is ignored.
#[derive(Debug, Clone, Copy, Default)]
pub struct Rules {
    pub include_ignored: bool,
    pub include_hidden: bool,
}

fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

/// Where a find or search walks: `(root, dir)`, `dir` being `rel` under `root`.
/// Refused when `rel` is absolute, climbs with `..`, is not a directory, or
/// resolves through a link to somewhere outside the workspace. Both come back
/// resolved, so the walk is of the folder that was checked, not of a path a
/// link swapped in since; a folder the person linked in (`folder_links`) keeps
/// its path under the root, which is how its files are named.
pub fn scope_dir(root: &Path, rel: Option<&str>) -> Result<(PathBuf, PathBuf), AppCommandError> {
    let Ok(canonical_root) = zwiim_platform::paths::resolve(&root) else {
        return Err(AppCommandError::not_found("Directory not found"));
    };
    let rel = rel
        .map(|s| s.trim_matches('/'))
        .filter(|s| !s.is_empty() && *s != ".");
    let Some(rel) = rel else {
        return Ok((canonical_root.clone(), canonical_root));
    };
    let dir = folder_commands::resolve_tree_path(root, rel)?;
    let Ok(canonical_dir) = zwiim_platform::paths::resolve(&dir) else {
        return Err(AppCommandError::not_found("Directory not found"));
    };
    if !folder_commands::is_within_workspace(&canonical_root, &canonical_dir) {
        return Err(AppCommandError::invalid_input(
            "Path is outside the workspace",
        ));
    }
    if !canonical_dir.is_dir() {
        return Err(AppCommandError::not_found("Directory not found"));
    }
    if canonical_dir.starts_with(&canonical_root) {
        Ok((canonical_root, canonical_dir))
    } else {
        Ok((root.to_path_buf(), dir))
    }
}

/// Where a walk of `dir` starts: the workspace root, so every ignore file on
/// the way down applies, unless a link stands between them (walks never follow
/// one); then `dir` itself, with its own ignore files only.
fn walk_base(root: &Path, dir: &Path) -> PathBuf {
    let Ok(rel) = dir.strip_prefix(root) else {
        return dir.to_path_buf();
    };
    let mut at = root.to_path_buf();
    for part in rel.components() {
        at.push(part);
        let link = std::fs::symlink_metadata(&at).map_or(true, |m| m.file_type().is_symlink());
        if link {
            return dir.to_path_buf();
        }
    }
    root.to_path_buf()
}

/// A walk of `dir` (and `depth` levels under it, all when `None`) that applies
/// `rules`. Entries above `dir` are passed through on the way down only; the
/// caller skips them.
fn walker(root: &Path, dir: &Path, rules: Rules, depth: Option<usize>) -> ignore::Walk {
    let base = walk_base(root, dir);
    let above = dir
        .strip_prefix(&base)
        .map_or(0, |r| r.components().count());
    let scope = dir.to_path_buf();
    let mut builder = WalkBuilder::new(&base);
    builder
        .hidden(false)
        .parents(false)
        .ignore(!rules.include_ignored)
        .git_ignore(!rules.include_ignored)
        .git_exclude(!rules.include_ignored)
        .git_global(false)
        .require_git(false)
        .follow_links(false)
        // Folders are listed in no order of their own on Linux.
        .sort_by_file_name(|a, b| a.cmp(b))
        .max_depth(depth.map(|d| above + d))
        .filter_entry(move |e| {
            let path = e.path();
            if !path.starts_with(&scope) {
                return scope.starts_with(path);
            }
            if path == scope {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            if e.file_type().is_some_and(|t| t.is_dir())
                && FILE_TREE_IGNORED_DIRS.contains(&name.as_ref())
            {
                return false;
            }
            name != ".DS_Store" && (rules.include_hidden || !is_hidden(&name))
        });
    builder.build()
}

/// A `workspace.tree` node as the protocol shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TreeEntry {
    File {
        name: String,
        path: String,
        /// Named by an ignore file; listed only when ignored files are asked for.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        ignored: bool,
    },
    Dir {
        name: String,
        path: String,
        children: Vec<TreeEntry>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        symlink: bool,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        ignored: bool,
    },
}

/// `nodes`, the walk of `dir` to `depth` with paths relative to `root`, with
/// hidden and ignored entries taken out or, when `rules` asks for them, kept
/// and ignored ones marked. What sits under a link is never judged ignored:
/// the ignore walk doesn't follow links, so it has no say there.
pub fn filter_tree(
    root: &Path,
    dir: &Path,
    nodes: Vec<FileTreeNode>,
    rules: Rules,
    depth: Option<usize>,
) -> Vec<TreeEntry> {
    let kept: HashSet<PathBuf> = walker(
        root,
        dir,
        Rules {
            include_ignored: false,
            include_hidden: true,
        },
        depth,
    )
    .filter_map(Result::ok)
    .map(|e| e.into_path())
    .collect();
    // An ignored `dir` lists nothing as kept; asked for by path, it is shown as is.
    let judge = kept.contains(dir);
    entries(root, nodes, &kept, rules, judge)
}

/// `nodes` as the protocol shows them, every one listed and none judged.
pub fn unfiltered(nodes: Vec<FileTreeNode>) -> Vec<TreeEntry> {
    let all = Rules {
        include_ignored: true,
        include_hidden: true,
    };
    entries(Path::new(""), nodes, &HashSet::new(), all, false)
}

fn entries(
    root: &Path,
    nodes: Vec<FileTreeNode>,
    kept: &HashSet<PathBuf>,
    rules: Rules,
    judge: bool,
) -> Vec<TreeEntry> {
    let mut out = Vec::with_capacity(nodes.len());
    for node in nodes {
        let (name, path) = match &node {
            FileTreeNode::File { name, path } | FileTreeNode::Dir { name, path, .. } => {
                (name, path)
            }
        };
        if !rules.include_hidden && is_hidden(name) {
            continue;
        }
        let ignored = judge && !kept.contains(&root.join(path));
        if ignored && !rules.include_ignored {
            continue;
        }
        out.push(match node {
            FileTreeNode::File { name, path } => TreeEntry::File {
                name,
                path,
                ignored,
            },
            FileTreeNode::Dir {
                name,
                path,
                children,
                symlink,
            } => TreeEntry::Dir {
                name,
                path,
                children: entries(root, children, kept, rules, judge && !symlink),
                symlink,
                ignored,
            },
        });
    }
    out
}

/// Stops a find or search: past its time, out of entries, superseded, or no
/// longer awaited.
struct Budget {
    deadline: Instant,
    visited: usize,
    stop: Arc<AtomicBool>,
}

impl Budget {
    fn new(stop: Arc<AtomicBool>) -> Self {
        Self {
            deadline: Instant::now() + WALK_TIME,
            visited: 0,
            stop,
        }
    }

    /// Counts one entry; true once the walk must end.
    fn spent(&mut self) -> bool {
        self.visited += 1;
        self.visited > WALK_ENTRIES_MAX
            || self.stop.load(Ordering::Relaxed)
            || Instant::now() >= self.deadline
    }
}

static RUNNING: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = LazyLock::new(Default::default);

/// One find or search in flight. Starting one under a key stops the one
/// running under it; dropping it (finished, or its caller gone) stops it too.
pub struct Run {
    key: Option<String>,
    stop: Arc<AtomicBool>,
}

impl Run {
    pub fn start(key: Option<String>) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        if let Some(key) = &key {
            let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(older) = running.insert(key.clone(), stop.clone()) {
                older.store(true, Ordering::Relaxed);
            }
        }
        Self { key, stop }
    }

    pub fn stop_flag(&self) -> Arc<AtomicBool> {
        self.stop.clone()
    }
}

impl Drop for Run {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(key) = &self.key {
            let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
            if running.get(key).is_some_and(|s| Arc::ptr_eq(s, &self.stop)) {
                running.remove(key);
            }
        }
    }
}

fn rel_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?.to_string_lossy();
    Some(zwiim_platform::paths::with_slashes(&rel).into_owned())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FoundFile {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Serialize)]
pub struct FindResult {
    pub files: Vec<FoundFile>,
    /// More files may match than were returned.
    pub truncated: bool,
}

/// Files under `dir` whose name or path holds `query`, ignoring case: exact
/// names first, then names that start with it, names that hold it, and paths
/// that hold it; shorter paths first within each.
pub fn find(
    root: &Path,
    dir: &Path,
    query: &str,
    rules: Rules,
    limit: usize,
    stop: Arc<AtomicBool>,
) -> FindResult {
    let needle = query.trim().to_lowercase();
    let mut budget = Budget::new(stop);
    let mut found: Vec<(u8, FoundFile)> = Vec::new();
    let mut truncated = false;
    for entry in walker(root, dir, rules, None) {
        if budget.spent() {
            truncated = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        // A link to a file is listed, as the tree lists it; a link to a folder is not a file.
        let file = entry
            .file_type()
            .is_some_and(|t| t.is_file() || (t.is_symlink() && entry.path().is_file()));
        if !file || !entry.path().starts_with(dir) {
            continue;
        }
        let Some(path) = rel_path(root, entry.path()) else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let lower = name.to_lowercase();
        let rank = if lower == needle {
            0
        } else if lower.starts_with(&needle) {
            1
        } else if lower.contains(&needle) {
            2
        } else if path.to_lowercase().contains(&needle) {
            3
        } else {
            continue;
        };
        found.push((rank, FoundFile { name, path }));
        if found.len() >= FIND_GATHER_MAX {
            truncated = true;
            break;
        }
    }
    found.sort_by(|(ra, a), (rb, b)| {
        ra.cmp(rb)
            .then(a.path.len().cmp(&b.path.len()))
            .then(a.path.cmp(&b.path))
    });
    truncated |= found.len() > limit;
    found.truncate(limit);
    FindResult {
        files: found.into_iter().map(|(_, f)| f).collect(),
        truncated,
    }
}

/// How `files.search` matches its query.
#[derive(Debug, Clone, Copy, Default)]
pub struct Matching {
    pub regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
}

/// The query as a pattern; `invalid_input` for an empty query or a bad regex.
pub fn pattern(query: &str, how: Matching) -> Result<regex::Regex, AppCommandError> {
    if query.is_empty() {
        return Err(AppCommandError::invalid_input("Search for something"));
    }
    let body = if how.regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    let body = if how.whole_word {
        format!(r"\b(?:{body})\b")
    } else {
        body
    };
    regex::RegexBuilder::new(&body)
        .case_insensitive(!how.case_sensitive)
        .size_limit(1 << 20)
        .build()
        .map_err(|e| {
            AppCommandError::invalid_input("Not a valid regular expression")
                .with_detail(e.to_string())
        })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SearchMatch {
    pub path: String,
    /// 1-based.
    pub line: usize,
    /// The line, or the part of a long one around the match.
    pub text: String,
    /// Where the match sits in `text`, in UTF-16 code units (JavaScript string offsets).
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Serialize)]
pub struct SearchResult {
    pub matches: Vec<SearchMatch>,
    /// More may match: a cap or the time limit ended the search.
    pub truncated: bool,
}

/// Lines under `dir` that match `re`, file by file. Symlinks, binary files and
/// files over [`SEARCH_FILE_MAX_BYTES`] are skipped.
pub fn search(
    root: &Path,
    dir: &Path,
    re: &regex::Regex,
    rules: Rules,
    limit: usize,
    stop: Arc<AtomicBool>,
) -> SearchResult {
    let mut budget = Budget::new(stop);
    let mut matches = Vec::new();
    let mut read = 0u64;
    let mut truncated = false;
    'walk: for entry in walker(root, dir, rules, None) {
        if budget.spent() {
            truncated = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        // Never through a link: it could name a file outside, or a hidden one.
        if !entry.file_type().is_some_and(|t| t.is_file()) || !entry.path().starts_with(dir) {
            continue;
        }
        let Some(path) = rel_path(root, entry.path()) else {
            continue;
        };
        let Some(bytes) = read_searchable(entry.path()) else {
            continue;
        };
        read += bytes.len() as u64;
        let text = String::from_utf8_lossy(&bytes);
        let mut in_file = 0;
        for (i, line) in text.split('\n').enumerate() {
            let line = line.strip_suffix('\r').unwrap_or(line);
            let Some(m) = re.find(line) else { continue };
            if matches.len() >= limit {
                truncated = true;
                break 'walk;
            }
            matches.push(excerpt(&path, i + 1, line, m.start(), m.end()));
            in_file += 1;
            if in_file >= SEARCH_FILE_MATCHES_MAX {
                break;
            }
        }
        if read >= SEARCH_BYTES_MAX {
            truncated = true;
            break;
        }
    }
    SearchResult { matches, truncated }
}

/// A regular file's bytes, or `None` for one too large, binary or unreadable.
/// Opened without following a link swapped in since the walk saw it.
fn read_searchable(path: &Path) -> Option<Vec<u8>> {
    let file = folder_commands::open_no_follow(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > SEARCH_FILE_MAX_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(SEARCH_FILE_MAX_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
    let sniff = &bytes[..bytes.len().min(BINARY_SNIFF_BYTES)];
    (!sniff.contains(&0)).then_some(bytes)
}

/// The match at bytes `start..end` of `line`, with at most
/// [`SEARCH_LINE_CHARS`] of the line around it.
fn excerpt(path: &str, line_no: usize, line: &str, start: usize, end: usize) -> SearchMatch {
    let chars: Vec<(usize, char)> = line.char_indices().collect();
    let at = |byte: usize| chars.partition_point(|(b, _)| *b < byte);
    let (first, last) = (at(start), at(end));
    let lead = SEARCH_LINE_CHARS / 4;
    let from = if chars.len() <= SEARCH_LINE_CHARS {
        0
    } else {
        first
            .saturating_sub(lead)
            .min(chars.len() - SEARCH_LINE_CHARS)
    };
    let to = chars.len().min(from + SEARCH_LINE_CHARS);
    let units = |a: usize, b: usize| {
        chars[a..b]
            .iter()
            .map(|(_, c)| c.len_utf16())
            .sum::<usize>()
    };
    SearchMatch {
        path: path.to_string(),
        line: line_no,
        text: chars[from..to].iter().map(|(_, c)| c).collect(),
        start: units(from, first.clamp(from, to)),
        end: units(from, last.clamp(from, to)),
    }
}

#[cfg(test)]
mod tests;
