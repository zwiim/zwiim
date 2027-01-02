//! Which browser the sign-in window opens in (design 6.5). Sites such as X
//! distrust Chrome for Testing itself, so the window uses a Chromium browser
//! the person has installed: their default browser when it is one, else
//! the first installed of [`BROWSERS`], else the engine's own Chrome for
//! Testing. Whichever it is, it runs on a profile of its own with no
//! debugging flags, and only that process is ever quit.

use std::path::{Path, PathBuf};

/// A Chromium browser the sign-in window can open in: it takes
/// `--user-data-dir`, `--use-mock-keychain` and `--no-first-run`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Chromium {
    /// What the panel calls it.
    pub name: &'static str,
    /// Its bundle, in an Applications folder.
    pub app: &'static str,
    /// Its executable inside the bundle.
    pub binary: &'static str,
}

/// In order of preference. Arc is left out: it keeps its own profiles and
/// does not take `--user-data-dir`.
pub const BROWSERS: &[Chromium] = &[
    Chromium { name: "Chrome", app: "Google Chrome.app", binary: "Contents/MacOS/Google Chrome" },
    Chromium { name: "Brave", app: "Brave Browser.app", binary: "Contents/MacOS/Brave Browser" },
    Chromium { name: "Edge", app: "Microsoft Edge.app", binary: "Contents/MacOS/Microsoft Edge" },
    Chromium { name: "Chromium", app: "Chromium.app", binary: "Contents/MacOS/Chromium" },
    Chromium { name: "Vivaldi", app: "Vivaldi.app", binary: "Contents/MacOS/Vivaldi" },
];

/// What the panel calls the engine's own browser, the last resort.
pub const ENGINE_BROWSER: &str = "Chrome for Testing";

/// The browser chosen: its name and executable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chosen {
    pub name: String,
    pub binary: PathBuf,
}

/// The sign-in browser: `default_app` (the person's default browser's
/// bundle) when it is one of [`BROWSERS`], else the first of them found in
/// `folders`, else `engine` (Chrome for Testing).
pub fn choose(default_app: Option<&Path>, folders: &[PathBuf], engine: Option<PathBuf>) -> Option<Chosen> {
    let found = |app: &Path, b: &Chromium| {
        let binary = app.join(b.binary);
        binary.is_file().then(|| Chosen { name: b.name.to_string(), binary })
    };
    if let Some(app) = default_app {
        let named = app.file_name().and_then(|n| n.to_str());
        if let Some(b) = BROWSERS.iter().find(|b| Some(b.app) == named) {
            if let Some(chosen) = found(app, b) {
                return Some(chosen);
            }
        }
    }
    for b in BROWSERS {
        for folder in folders {
            if let Some(chosen) = found(&folder.join(b.app), b) {
                return Some(chosen);
            }
        }
    }
    engine.map(|binary| Chosen { name: ENGINE_BROWSER.to_string(), binary })
}

/// Where apps are installed: `/Applications` and `~/Applications`.
pub fn app_folders() -> Vec<PathBuf> {
    let mut folders = vec![PathBuf::from("/Applications")];
    if let Some(home) = zwiim_platform::paths::home() {
        folders.push(home.join("Applications"));
    }
    folders
}

/// The bundle of the person's default browser: the app LaunchServices
/// opens an https link with (`NSWorkspace URLForApplicationToOpenURL`).
pub fn default_app() -> Option<PathBuf> {
    let out = std::process::Command::new("/usr/bin/osascript")
        .args([
            "-l",
            "JavaScript",
            "-e",
            "ObjC.import('AppKit'); \
             const u = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('https://example.com')); \
             u.isNil() ? '' : u.path.js",
        ])
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && !path.is_empty()).then(|| PathBuf::from(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An Applications folder holding the bundles `apps`.
    fn folder(apps: &[&Chromium]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for b in apps {
            let binary = dir.path().join(b.app).join(b.binary);
            std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
            std::fs::write(&binary, "").unwrap();
        }
        dir
    }

    const CHROME: &Chromium = &BROWSERS[0];
    const BRAVE: &Chromium = &BROWSERS[1];
    const EDGE: &Chromium = &BROWSERS[2];

    #[test]
    fn the_default_browser_comes_first_when_it_is_chromium() {
        let apps = folder(&[CHROME, BRAVE]);
        let folders = vec![apps.path().to_path_buf()];
        let brave = apps.path().join(BRAVE.app);
        let got = choose(Some(&brave), &folders, None).unwrap();
        assert_eq!((got.name.as_str(), got.binary), ("Brave", brave.join(BRAVE.binary)));
    }

    #[test]
    fn otherwise_the_first_installed_of_the_list_then_chrome_for_testing() {
        let user = folder(&[EDGE]);
        let system = folder(&[BRAVE]);
        let folders = vec![system.path().to_path_buf(), user.path().to_path_buf()];
        // Safari is the default: not Chromium.
        let safari = PathBuf::from("/Applications/Safari.app");
        assert_eq!(choose(Some(&safari), &folders, None).unwrap().name, "Brave", "Brave before Edge");
        let only_edge = vec![user.path().to_path_buf()];
        assert_eq!(choose(None, &only_edge, None).unwrap().name, "Edge");
        let engine = PathBuf::from("/data/engine/Google Chrome for Testing");
        let none = choose(None, &[tempfile::tempdir().unwrap().path().to_path_buf()], Some(engine.clone()));
        assert_eq!(none, Some(Chosen { name: ENGINE_BROWSER.into(), binary: engine }));
        // A default bundle that is gone falls through to the list.
        let gone = PathBuf::from("/nowhere/Google Chrome.app");
        assert_eq!(choose(Some(&gone), &folders, None).unwrap().name, "Brave");
    }
}
