//! The worktree's `.zwiim/` folder: user uploads, agent images and saved
//! tasks. Created with the worktree, excluded from Git before it exists, so
//! it is visible in the file tree but can never be staged.

use std::path::{Path, PathBuf};

use crate::commands::folder_links;

/// The folder itself, under the worktree.
pub(crate) const ROOT: &str = ".zwiim";
/// Its line in the repository's Git exclude file.
pub(crate) const EXCLUDE: &str = ".zwiim/";
/// Files the user attached to prompts.
pub(crate) const ATTACHMENTS: &str = ".zwiim/attachments";
/// Images agents captured or generated.
pub(crate) const IMAGES: &str = ".zwiim/images";
/// Each session's saved tasks (`crate::session_plans`), created on first save.
pub(crate) const TASKS: &str = ".zwiim/tasks";

/// Best-effort: a failure is logged and the worktree is still created.
/// `attachments::store` and `agent_images::save` create the folders lazily
/// for worktrees made before this existed.
pub(super) async fn prepare(worktree: &Path) {
    folder_links::add_to_git_exclude(worktree, EXCLUDE).await;
    for dir in [ATTACHMENTS, IMAGES] {
        if let Err(e) = tokio::fs::create_dir_all(worktree.join(dir)).await {
            tracing::warn!("[worktree] could not create {dir} in {}: {e}", worktree.display());
        }
    }
}

/// Create `rel` (a path under the worktree, such as [`IMAGES`]) one level at
/// a time and return `root.join(rel)`. `root` itself is never created: an
/// archived worktree's folder is gone, and `create_dir_all` would bring it
/// back on disk. A missing `root` is `NotFound`.
pub(crate) fn create_under(root: &Path, rel: &Path) -> std::io::Result<PathBuf> {
    let mut dir = root.to_path_buf();
    for level in rel.components() {
        dir.push(level);
        match std::fs::create_dir(&dir) {
            Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e),
            _ => {}
        }
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_under_makes_each_level() {
        let dir = tempfile::tempdir().unwrap();
        let made = create_under(dir.path(), Path::new(".zwiim/tasks/s1")).unwrap();
        assert_eq!(made, dir.path().join(".zwiim/tasks/s1"));
        assert!(made.is_dir());
        create_under(dir.path(), Path::new(".zwiim/tasks/s1")).expect("already there is fine");
    }

    #[test]
    fn create_under_never_recreates_a_removed_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("archived-worktree");
        let err = create_under(&gone, Path::new(IMAGES)).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
        assert!(!gone.exists());
    }
}
