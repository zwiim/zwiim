//! Showing a folder or file of this computer in its file manager.

use std::path::Path;

/// Why `path` cannot be shown: only an existing folder or file, named in full, is.
fn refusal(path: &Path) -> Option<&'static str> {
    if !path.is_absolute() {
        Some("Only a full path can be shown")
    } else if !path.exists() {
        Some("That folder or file does not exist on this computer")
    } else {
        None
    }
}

/// Show folder or file `path` in the file manager, never opened with an
/// app: on macOS it is selected in its parent, since opening a folder that
/// is an app bundle would launch it. Elsewhere a file's folder is shown.
#[tauri::command]
pub fn reveal_folder(path: String) -> Result<(), String> {
    let path = Path::new(&path);
    if let Some(reason) = refusal(path) {
        return Err(reason.into());
    }
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg("-R").arg(path);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("explorer");
        if path.is_dir() {
            c.arg(path);
        } else {
            c.arg(format!("/select,{}", path.display()));
        }
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(if path.is_dir() { path } else { path.parent().unwrap_or(path) });
        c
    };
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Cannot show it: {e}"))
}

#[cfg(test)]
mod tests {
    use super::refusal;

    #[test]
    fn shows_only_an_existing_folder_or_file_named_in_full() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(refusal(dir.path()), None);
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(refusal(&file), None);
        assert!(refusal(&dir.path().join("gone")).is_some());
        assert!(refusal(std::path::Path::new("relative/dir")).is_some());
    }
}
