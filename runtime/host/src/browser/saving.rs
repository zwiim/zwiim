//! Where the Host browser saves downloads (design, decision 13).
//!
//! A session's tab saves to `<worktree>/.zwiim/browser/<id>/`, `<id>` being
//! the session id's first 8 characters, unless another session in that
//! worktree shares them; the folder goes with the session. The person may
//! choose a root folder instead (the Host setting `browser_download_root`),
//! which every worktree follows: `<root>/zwiim/<repo>/downloads/`, never
//! deleted by Zwiim. The person's own tabs save to `~/Downloads`.
//!
//! The engine saves each download under its guid and the Host gives it the
//! page's file name once it is complete ([`free_name`]).

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};

use super::store::TabOwner;
use crate::db::entities::{conversation, folder};
use crate::db::error::DbError;
use crate::db::service::app_metadata_service;

const ROOT_KEY: &str = "browser_download_root";
/// Characters of the session id that name its folder.
const SHORT_ID: usize = 8;
/// Longest file name the Host gives a download, in characters.
const MAX_NAME: usize = 200;
/// Most files `browser.downloads.list` returns, the newest.
const MAX_LISTED: usize = 100;
/// What the engine names a download it is still writing.
const PARTIAL_SUFFIX: &str = ".crdownload";

/// The root folder the person chose, if any.
pub async fn root(conn: &DatabaseConnection) -> Result<Option<PathBuf>, DbError> {
    Ok(app_metadata_service::get_value(conn, ROOT_KEY)
        .await?
        .filter(|raw| !raw.is_empty())
        .map(PathBuf::from))
}

/// Choose the root folder, or go back to the default with `None`.
pub async fn set_root(conn: &DatabaseConnection, root: Option<&Path>) -> Result<(), DbError> {
    let raw = root
        .map(|r| r.to_string_lossy().into_owned())
        .unwrap_or_default();
    app_metadata_service::upsert_value(conn, ROOT_KEY, &raw).await
}

/// Where `owner`'s tabs save downloads; none for a lane or when the
/// session is gone.
pub async fn folder_for(conn: &DatabaseConnection, owner: &TabOwner) -> Option<PathBuf> {
    let session_id = match owner {
        TabOwner::Personal => {
            return dirs::download_dir().or_else(|| zwiim_platform::paths::home().map(|h| h.join("Downloads")))
        }
        TabOwner::Session { session_id } => session_id,
        // Files reach a lane's pages through `playbook_attach_file` only.
        TabOwner::Lane { .. } => return None,
    };
    let row = crate::session::resolve(conn, session_id).await.ok()?;
    let worktree = folder::Entity::find_by_id(row.folder_id)
        .one(conn)
        .await
        .ok()??;
    if let Some(root) = root(conn).await.ok()? {
        let repo = match worktree.parent_id {
            Some(parent) => folder::Entity::find_by_id(parent).one(conn).await.ok()??,
            None => worktree,
        };
        return Some(
            root.join("zwiim")
                .join(repo_name(&repo.path))
                .join("downloads"),
        );
    }
    let id = short_id(conn, row.folder_id, session_id).await;
    Some(default_folder(Path::new(&worktree.path), &id))
}

/// Session `session_id`'s worktree; none when the session is gone.
pub async fn worktree_of(conn: &DatabaseConnection, session_id: &str) -> Option<PathBuf> {
    let row = crate::session::resolve(conn, session_id).await.ok()?;
    let worktree = folder::Entity::find_by_id(row.folder_id)
        .one(conn)
        .await
        .ok()??;
    Some(PathBuf::from(worktree.path))
}

/// The default folder of the session whose folder name is `id`.
pub fn default_folder(worktree: &Path, id: &str) -> PathBuf {
    worktree.join(".zwiim").join("browser").join(id)
}

/// The worktree `dir` is the default download folder of, if it is one, so
/// its `.zwiim/` can be kept out of Git.
pub fn worktree_of_default(dir: &Path) -> Option<&Path> {
    let browser = dir.parent()?;
    let zwiim = browser.parent()?;
    (browser.file_name()? == "browser" && zwiim.file_name()? == ".zwiim").then(|| zwiim.parent())?
}

/// The default folder of session `session_id`, to remove with it; none
/// when the person chose a root folder or the session is gone.
pub async fn session_folder(conn: &DatabaseConnection, session_id: &str) -> Option<PathBuf> {
    if root(conn).await.ok()?.is_some() {
        return None;
    }
    let row = crate::session::resolve(conn, session_id).await.ok()?;
    let worktree = folder::Entity::find_by_id(row.folder_id)
        .one(conn)
        .await
        .ok()??;
    let id = short_id(conn, row.folder_id, session_id).await;
    Some(default_folder(Path::new(&worktree.path), &id))
}

/// Remove a deleted session's default download folder, found with
/// [`session_folder`] before the delete.
pub async fn remove(dir: &Path) {
    match tokio::fs::remove_dir_all(dir).await {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => tracing::warn!(error = %e, "could not remove a session's browser downloads"),
    }
}

/// The session id's first characters, or all of it when another session in
/// the same worktree starts the same way.
async fn short_id(conn: &DatabaseConnection, folder_id: i32, session_id: &str) -> String {
    let Some(short) = session_id.get(..SHORT_ID) else {
        return session_id.to_string();
    };
    let shared = conversation::Entity::find()
        .filter(conversation::Column::FolderId.eq(folder_id))
        .filter(conversation::Column::SessionId.starts_with(short))
        .filter(conversation::Column::SessionId.ne(session_id))
        .one(conn)
        .await;
    match shared {
        Ok(None) => short.to_string(),
        _ => session_id.to_string(),
    }
}

/// The repository's folder name, safe as one path component.
fn repo_name(path: &str) -> String {
    let name = Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    safe_component(&name).unwrap_or_else(|| "repository".into())
}

/// `name` as one plain path component: no separators, not `.` or `..`.
fn safe_component(name: &str) -> Option<String> {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .take(MAX_NAME)
        .collect();
    let cleaned = cleaned.trim();
    (!cleaned.is_empty() && cleaned != "." && cleaned != "..")
        .then(|| zwiim_platform::paths::storable_name(cleaned).into_owned())
}

/// A path in `dir` for the page's file name `suggested` that nothing uses
/// yet: `report.pdf`, then `report (1).pdf`, `report (2).pdf`.
pub fn free_name(dir: &Path, suggested: &str) -> PathBuf {
    let name = safe_component(suggested).unwrap_or_else(|| "download".into());
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name.as_str(), ""),
    };
    let mut candidate = dir.join(&name);
    let mut n = 1;
    while candidate.exists() || candidate.is_symlink() {
        candidate = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    candidate
}

/// Move the finished download `saved` into `dir` under a free name from
/// `suggested`, copying when `dir` is on another volume. The new path.
pub fn save_as(saved: &Path, dir: &Path, suggested: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let named = free_name(dir, suggested);
    match std::fs::rename(saved, &named) {
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {
            std::fs::copy(saved, &named)?;
            std::fs::remove_file(saved)?;
        }
        other => other?,
    }
    Ok(named)
}

/// Mark a finished download as from the internet (`com.apple.quarantine`,
/// as browsers do), so Gatekeeper checks what is opened or unpacked from it.
/// Best effort; nothing to do off macOS. Not for the PDFs the Host prints.
pub fn quarantine(path: &Path) {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt as _;
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let value = format!("0081;{secs:x};Zwiim;");
        let (Ok(file), Ok(name)) = (
            std::ffi::CString::new(path.as_os_str().as_bytes()),
            std::ffi::CString::new(QUARANTINE),
        ) else {
            return;
        };
        // SAFETY: both strings are NUL-terminated and outlive the call; the
        // value is a valid buffer of the length given.
        let set = unsafe {
            libc::setxattr(
                file.as_ptr(),
                name.as_ptr(),
                value.as_ptr().cast(),
                value.len(),
                0,
                0,
            )
        };
        if set != 0 {
            tracing::warn!(
                error = %std::io::Error::last_os_error(),
                "could not mark a browser download as from the internet"
            );
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = path;
}

#[cfg(target_os = "macos")]
const QUARANTINE: &str = "com.apple.quarantine";

/// The quarantine value of `path`, if it has one.
#[cfg(all(test, target_os = "macos"))]
pub fn quarantine_of(path: &Path) -> Option<String> {
    use std::os::unix::ffi::OsStrExt as _;
    let file = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let name = std::ffi::CString::new(QUARANTINE).ok()?;
    let mut buf = [0u8; 256];
    // SAFETY: NUL-terminated strings and a buffer of the length given.
    let n = unsafe {
        libc::getxattr(
            file.as_ptr(),
            name.as_ptr(),
            buf.as_mut_ptr().cast(),
            buf.len(),
            0,
            0,
        )
    };
    (n >= 0).then(|| String::from_utf8_lossy(&buf[..n as usize]).into_owned())
}

/// A finished file in a downloads folder.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct SavedFile {
    pub name: String,
    /// Bytes.
    pub size: u64,
    /// Last changed, in ms since the epoch.
    pub modified_ms: i64,
}

/// The files directly in `dir`, newest first, at most [`MAX_LISTED`]:
/// never a dot-file, a folder, a link, or a download still being written
/// (named by its guid in `saving`, or `.crdownload`).
pub fn list(dir: &Path, saving: &HashSet<String>) -> Vec<SavedFile> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<SavedFile> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let partial = name.starts_with('.')
                || name.ends_with(PARTIAL_SUFFIX)
                || saving.contains(&name);
            if partial {
                return None;
            }
            let meta = e.metadata().ok()?;
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
            Some(SavedFile {
                name,
                size: meta.len(),
                modified_ms,
            })
        })
        .collect();
    files.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.name.cmp(&b.name)));
    files.truncate(MAX_LISTED);
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_one_safe_component_and_never_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            free_name(dir.path(), "report.pdf"),
            dir.path().join("report.pdf")
        );
        std::fs::write(dir.path().join("report.pdf"), "").unwrap();
        std::fs::write(dir.path().join("report (1).pdf"), "").unwrap();
        assert_eq!(
            free_name(dir.path(), "report.pdf"),
            dir.path().join("report (2).pdf")
        );
        assert_eq!(
            free_name(dir.path(), "../../etc/passwd"),
            dir.path().join(".._.._etc_passwd")
        );
        assert_eq!(free_name(dir.path(), ".."), dir.path().join("download"));
        assert_eq!(free_name(dir.path(), ""), dir.path().join("download"));
        assert_eq!(free_name(dir.path(), ".env"), dir.path().join(".env"));
        assert_eq!(free_name(dir.path(), "notes"), dir.path().join("notes"));
        std::fs::write(dir.path().join("notes"), "").unwrap();
        assert_eq!(free_name(dir.path(), "notes"), dir.path().join("notes (1)"));
    }

    #[test]
    fn a_folder_lists_its_finished_files_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let at = |secs: u64| std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs);
        let write = |name: &str, body: &str, secs: u64| {
            let path = dir.path().join(name);
            std::fs::write(&path, body).unwrap();
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(at(secs))
                .unwrap();
        };
        write("old.csv", "a,b", 1_000);
        write("new.pdf", "%PDF-1", 2_000);
        write(".DS_Store", "", 3_000);
        write("half.zip.crdownload", "", 3_000);
        write("6f1c2d3e-guid", "", 3_000);
        std::fs::create_dir(dir.path().join("folder")).unwrap();
        let saving = HashSet::from(["6f1c2d3e-guid".to_string()]);
        assert_eq!(
            list(dir.path(), &saving),
            [
                SavedFile {
                    name: "new.pdf".into(),
                    size: 6,
                    modified_ms: 2_000_000
                },
                SavedFile {
                    name: "old.csv".into(),
                    size: 3,
                    modified_ms: 1_000_000
                },
            ]
        );
        // A folder not made yet holds nothing.
        assert!(list(&dir.path().join("gone"), &saving).is_empty());
    }

    #[test]
    fn a_folder_lists_at_most_its_newest_hundred() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..(MAX_LISTED + 5) {
            let path = dir.path().join(format!("f{i}"));
            std::fs::write(&path, "").unwrap();
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(
                    std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000 + i as u64),
                )
                .unwrap();
        }
        let listed = list(dir.path(), &HashSet::new());
        assert_eq!(listed.len(), MAX_LISTED);
        assert_eq!(listed[0].name, format!("f{}", MAX_LISTED + 4));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_download_moves_into_its_owners_folder_under_its_name() {
        let dir = tempfile::tempdir().unwrap();
        let landing = dir.path().join("Downloads");
        std::fs::create_dir_all(&landing).unwrap();
        let saved = landing.join("6f0c-guid");
        std::fs::write(&saved, "x").unwrap();
        let own = dir.path().join("wt/.zwiim/browser/ab12cd34");
        let named = save_as(&saved, &own, "report.pdf").unwrap();
        assert_eq!(named, own.join("report.pdf"));
        assert_eq!(std::fs::read_to_string(&named).unwrap(), "x");
        assert!(!saved.exists());
        // In place, it is only named.
        let again = landing.join("7a1d-guid");
        std::fs::write(&again, "y").unwrap();
        assert_eq!(save_as(&again, &landing, "a.txt").unwrap(), landing.join("a.txt"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_download_is_marked_as_from_the_internet() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("download.gz");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(quarantine_of(&file), None);
        quarantine(&file);
        let value = quarantine_of(&file).unwrap();
        let parts: Vec<&str> = value.split(';').collect();
        assert_eq!((parts[0], parts[2], parts[3]), ("0081", "Zwiim", ""));
        assert!(u64::from_str_radix(parts[1], 16).unwrap() > 0);
    }

    #[test]
    fn a_repository_name_is_one_component() {
        assert_eq!(repo_name("/Users/a/code/zwiim"), "zwiim");
        assert_eq!(repo_name("/"), "repository");
    }
}
