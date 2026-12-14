//! The browser engine: a Chrome for Testing child process, run with no
//! window (`--headless=new`), that the Host downloads, starts and talks CDP
//! to (design 5). Clients never see it; they
//! see the tabs `BrowserService` reports.
//!
//! - `install` — the pinned download, its hash check and unpacking
//! - `launch`  — starting it with the CDP pipe on fd 3 and 4
//! - `cdp`     — the CDP connection: calls, replies and events
//! - `manager` — one engine kept running: lazy start, restarts, `crash_loop`

pub mod cdp;
#[cfg(test)]
pub mod fake;
pub mod install;
#[cfg(unix)]
pub mod launch;
pub mod manager;

use manager::EngineError;

/// How long a fresh engine has to answer before its start counts as failed.
#[cfg(unix)]
const FIRST_ANSWER: std::time::Duration = std::time::Duration::from_secs(10);

impl From<install::SetupError> for EngineError {
    fn from(e: install::SetupError) -> Self {
        EngineError {
            code: e.code(),
            message: e.to_string(),
        }
    }
}

/// Under the browser's directory, where sign-in windows' own profiles go.
pub const SIGNIN_DIR: &str = "signin";

/// Where the browser keeps its files under the Host's data directory:
/// `engine/chrome-<version>/`, `profile/`, `engine.log` and `personal.snapshot`.
pub fn browser_dir(data_dir: &std::path::Path) -> std::path::PathBuf {
    data_dir.join("browser")
}

/// What the Google sign-in window needs (design 6.5): where its own
/// profiles go, how to open the window on one, and how to read the cookies
/// it left there.
pub struct SignInTools {
    pub root: std::path::PathBuf,
    /// Open the window on a profile, at a page: the process, and the name
    /// of the browser it is.
    pub window: std::sync::Arc<
        dyn Fn(&std::path::Path, &str) -> std::io::Result<(tokio::process::Child, String)> + Send + Sync,
    >,
    /// The cookies in the window's profile now, as its database holds them.
    pub watch: std::sync::Arc<
        dyn Fn(&std::path::Path) -> Result<Vec<super::signin_watch::DbCookie>, String> + Send + Sync,
    >,
    /// How often the profile is read, and how long the window may stay open.
    pub poll: std::time::Duration,
    pub timeout: std::time::Duration,
    /// Ask the window with this process id to quit as ⌘Q does; whether
    /// it was asked.
    pub quit: std::sync::Arc<
        dyn Fn(u32) -> futures::future::BoxFuture<'static, bool> + Send + Sync,
    >,
    /// What the window left in its profile for a site.
    pub read_cookies: std::sync::Arc<
        dyn Fn(
                std::path::PathBuf,
                String,
            ) -> futures::future::BoxFuture<'static, Result<super::signin_watch::Import, String>>
            + Send
            + Sync,
    >,
    /// How long after a failed import it is tried once more.
    pub retry: std::time::Duration,
}

pub type SignInFn = std::sync::Arc<SignInTools>;

/// How often the sign-in window's cookies are read.
pub const SIGNIN_POLL: std::time::Duration = std::time::Duration::from_secs(2);
/// How long after a failed import of a sign-in it is tried once more.
pub const SIGNIN_RETRY: std::time::Duration = std::time::Duration::from_secs(30);
/// How long the sign-in window may stay open before it is called off.
pub const SIGNIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// The Host's sign-in window: the installed engine's binary, on a profile
/// of its own under `signin_root`.
#[cfg(unix)]
pub fn host_signin(root: std::path::PathBuf, signin_root: std::path::PathBuf) -> SignInFn {
    use futures::FutureExt;
    let binary = move || -> std::io::Result<std::path::PathBuf> {
        let pin = install::pin().ok_or_else(|| std::io::Error::other("no browser engine for this Mac"))?;
        install::installed(&root, &pin)
            .map(|i| i.binary)
            .ok_or_else(|| std::io::Error::other("the browser engine is not installed yet"))
    };
    std::sync::Arc::new(SignInTools {
        root: signin_root,
        // The person's Chromium browser when they have one (sites such as X
        // distrust Chrome for Testing), else the engine's.
        window: std::sync::Arc::new(move |dir, url| {
            use super::signin_browser as b;
            let chosen = b::choose(b::default_app().as_deref(), &b::app_folders(), binary().ok())
                .ok_or_else(|| std::io::Error::other("no browser to sign in with"))?;
            Ok((launch::spawn_window(&chosen.binary, dir, url)?, chosen.name))
        }),
        watch: std::sync::Arc::new(|dir| super::signin_watch::read_db(dir)),
        poll: SIGNIN_POLL,
        timeout: SIGNIN_TIMEOUT,
        quit: std::sync::Arc::new(|pid| launch::quit_window(pid).boxed()),
        // From the window's database: Chrome for Testing does not open a
        // profile Brave wrote.
        retry: SIGNIN_RETRY,
        read_cookies: std::sync::Arc::new(|dir, site| {
            async move {
                tokio::task::spawn_blocking(move || super::signin_watch::import(&dir, &site))
                    .await
                    .map_err(|e| e.to_string())?
            }
            .boxed()
        }),
    })
}

/// No engine for this platform (design 11.5).
#[cfg(not(unix))]
pub fn host_start(_root: std::path::PathBuf) -> manager::StartFn {
    manager::start_fn(|| async { Err(install::SetupError::Unsupported.into()) })
}

/// The Host's engine starter: install the pinned engine under `root` if
/// needed, launch it, and wait for its first answer. Older versions are
/// removed only after the new one has answered.
#[cfg(unix)]
pub fn host_start(root: std::path::PathBuf) -> manager::StartFn {
    use futures::FutureExt;

    manager::start_fn(move || {
        let root = root.clone();
        async move {
            let pin = install::pin().ok_or(install::SetupError::Unsupported)?;
            let fetch = crate::adapters::HttpFetch::new();
            let installed = install::Installer {
                root: &root,
                pin,
                fetch: &fetch,
                downloads: Some(&crate::downloads::global()),
            }
            .ensure()
            .await?;
            let failed = |message: String| EngineError {
                code: "setup_failed",
                message,
            };
            let engine = launch::spawn(&launch::LaunchOptions {
                binary: installed.binary,
                profile_dir: launch::profile_dir(&root),
                renderer_limit: Some(super::governor::renderer_limit(
                    super::governor::budget(),
                )),
                log_file: root.parent().map(|p| p.join("engine.log")),
            })
            .map_err(|e| failed(format!("the browser engine could not start: {e}")))?;
            engine
                .cdp
                .call_with_timeout(
                    "Browser.getVersion",
                    serde_json::json!({}),
                    None,
                    FIRST_ANSWER,
                )
                .await
                .map_err(|e| failed(format!("the browser engine did not answer: {e}")))?;
            install::prune(&root, &pin.dir_name());
            let mut child = engine.child;
            Ok(manager::Running {
                cdp: engine.cdp,
                version: installed.version,
                pid: child.id(),
                exited: async move {
                    let _ = child.wait().await;
                }
                .boxed(),
            })
        }
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::manager::{EngineManager, EngineState};
    use super::*;

    /// Downloads the pinned engine (about 200 MB) into a temporary directory,
    /// starts it, kills it and checks it comes back.
    #[tokio::test]
    #[ignore = "downloads the engine; set ZWIIM_TEST_ENGINE_DOWNLOAD=1"]
    async fn the_host_installs_starts_and_restarts_the_real_engine() {
        assert!(std::env::var_os("ZWIIM_TEST_ENGINE_DOWNLOAD").is_some());
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("browser").join("engine");
        let m = EngineManager::new(host_start(root.clone()));

        let cdp = m.cdp().await.unwrap();
        let version = cdp
            .call("Browser.getVersion", serde_json::json!({}), None)
            .await
            .unwrap();
        assert!(version["product"]
            .as_str()
            .unwrap()
            .ends_with(install::VERSION));
        assert!(install::installed(&root, &install::pin().unwrap()).is_some());

        // The engine exits on its own; the manager starts a new one.
        let _ = cdp.call("Browser.close", serde_json::json!({}), None).await;
        let mut state = m.state();
        state
            .wait_for(|s| matches!(s, EngineState::Running { generation: 2, .. }))
            .await
            .unwrap();
        m.stop().await;
    }
}
