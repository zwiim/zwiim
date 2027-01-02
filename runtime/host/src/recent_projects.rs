//! Recent projects (UI revamp H5.4): the folders this Mac's agents worked in
//! lately, read from the agents' own history, for the first-launch page.
//!
//! Read-only and local: nothing here writes, and the list is only answered
//! to the Host's operator (`host.recent_projects` needs local authority), so
//! it never leaves the Mac. Covered: Claude Code (`~/.claude/projects`, each
//! project's newest transcript's `cwd`) and Codex (`~/.codex/sessions`, each
//! session's `session_meta` `cwd`). Other agents keep history where a folder
//! can't be read back cheaply (OpenCode's SQLite store, Gemini's hashed
//! folder names) and are left out.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use chrono::{DateTime, Utc};
use serde::Serialize;

/// The most projects answered.
pub const MAX_PROJECTS: usize = 20;
/// The most Codex sessions read, newest first.
const MAX_CODEX_SESSIONS: usize = 400;
/// The most lines of a transcript read for its folder.
const MAX_LINES: usize = 40;

/// One project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RecentProject {
    pub path: String,
    /// The folder's name.
    pub name: String,
    pub last_used_at: DateTime<Utc>,
    /// The agents whose history has it, as `agent.list` names them.
    pub agents: Vec<&'static str>,
}

/// Where each agent keeps its history.
pub struct Sources {
    /// Claude Code's `projects` folder.
    pub claude_projects: Option<PathBuf>,
    /// Codex's `sessions` folder.
    pub codex_sessions: Option<PathBuf>,
}

impl Sources {
    /// This Mac's: Claude Code's config folder (`CLAUDE_CONFIG_DIR` or
    /// `~/.claude`) and Codex's home (`CODEX_HOME` or `~/.codex`).
    pub fn system() -> Self {
        Self {
            claude_projects: Some(crate::adapters::claude_config_dir().join("projects")),
            codex_sessions: Some(crate::commands::acp::codex_home_dir().join("sessions")),
        }
    }
}

/// The projects in `sources`, newest first, each once, only folders that still
/// exist, none inside `worktrees` (Zwiim's own worktrees) and never the home
/// folder itself; at most [`MAX_PROJECTS`].
pub fn scan(sources: &Sources, worktrees: &Path) -> Vec<RecentProject> {
    let mut seen: Vec<(PathBuf, SystemTime, &'static str)> = Vec::new();
    if let Some(dir) = &sources.claude_projects {
        seen.extend(claude(dir).into_iter().map(|(p, t)| (p, t, "claude_code")));
    }
    if let Some(dir) = &sources.codex_sessions {
        seen.extend(codex(dir).into_iter().map(|(p, t)| (p, t, "codex")));
    }

    let home = zwiim_platform::paths::home();
    let mut by_path: HashMap<PathBuf, (SystemTime, Vec<&'static str>)> = HashMap::new();
    for (path, at, agent) in seen {
        let entry = by_path.entry(path).or_insert((at, Vec::new()));
        entry.0 = entry.0.max(at);
        if !entry.1.contains(&agent) {
            entry.1.push(agent);
        }
    }
    let mut out: Vec<RecentProject> = by_path
        .into_iter()
        .filter(|(path, _)| {
            path.is_absolute()
                && path.is_dir()
                && !zwiim_platform::paths::contains(worktrees, path)
                && !home
                    .as_deref()
                    .is_some_and(|home| zwiim_platform::paths::same(home, path))
        })
        .map(|(path, (at, mut agents))| {
            agents.sort_unstable();
            RecentProject {
                name: path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.to_string_lossy().into_owned()),
                path: path.to_string_lossy().into_owned(),
                last_used_at: DateTime::<Utc>::from(at),
                agents,
            }
        })
        .collect();
    out.sort_by(|a, b| {
        b.last_used_at
            .cmp(&a.last_used_at)
            .then_with(|| a.path.cmp(&b.path))
    });
    out.truncate(MAX_PROJECTS);
    out
}

fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// The first `cwd` in a JSON-lines file's first lines, found by `pick`.
fn first_cwd(path: &Path, pick: impl Fn(&serde_json::Value) -> Option<&str>) -> Option<PathBuf> {
    let file = std::fs::File::open(path).ok()?;
    BufReader::new(file)
        .lines()
        .take(MAX_LINES)
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(&line).ok())
        .find_map(|v| pick(&v).filter(|s| !s.is_empty()).map(PathBuf::from))
}

/// Each Claude Code project's folder, from its newest transcript, with when
/// that transcript last changed.
fn claude(projects: &Path) -> Vec<(PathBuf, SystemTime)> {
    let Ok(dirs) = std::fs::read_dir(projects) else {
        return Vec::new();
    };
    dirs.filter_map(Result::ok)
        .filter(|d| d.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|d| {
            let newest = std::fs::read_dir(d.path())
                .ok()?
                .filter_map(Result::ok)
                .map(|f| f.path())
                .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
                .filter_map(|p| modified(&p).map(|t| (p, t)))
                .max_by_key(|(_, t)| *t)?;
            let cwd = first_cwd(&newest.0, |v| v.get("cwd").and_then(|c| c.as_str()))?;
            Some((cwd, newest.1))
        })
        .collect()
}

/// Each recent Codex session's folder (`sessions/YYYY/MM/DD/*.jsonl`, newest
/// days first), with when its file last changed.
fn codex(sessions: &Path) -> Vec<(PathBuf, SystemTime)> {
    fn children(dir: &Path) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = std::fs::read_dir(dir)
            .map(|d| d.filter_map(Result::ok).map(|e| e.path()).collect())
            .unwrap_or_default();
        out.sort_unstable_by(|a, b| b.cmp(a));
        out
    }
    let mut files = Vec::new();
    'walk: for year in children(sessions).into_iter().filter(|p| p.is_dir()) {
        for month in children(&year).into_iter().filter(|p| p.is_dir()) {
            for day in children(&month).into_iter().filter(|p| p.is_dir()) {
                for file in children(&day) {
                    if file.extension().is_some_and(|e| e == "jsonl") {
                        files.push(file);
                        if files.len() >= MAX_CODEX_SESSIONS {
                            break 'walk;
                        }
                    }
                }
            }
        }
    }
    files
        .into_iter()
        .filter_map(|f| {
            let at = modified(&f)?;
            let cwd = first_cwd(&f, |v| {
                (v.get("type").and_then(|t| t.as_str()) == Some("session_meta"))
                    .then(|| v.get("payload")?.get("cwd")?.as_str())
                    .flatten()
            })?;
            Some((cwd, at))
        })
        .collect()
}

#[cfg(test)]
mod tests;
