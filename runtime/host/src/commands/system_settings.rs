// Modified from upstream Apache-2.0 source; see NOTICE.
use sea_orm::DatabaseConnection;

use crate::acp::terminal_runtime::TerminalShellRuntimeConfig;
use crate::app_error::AppCommandError;
use crate::db::service::app_metadata_service;
use crate::models::{
    AvailableTerminalShells, SystemLanguageSettings, SystemProxySettings, SystemTerminalSettings,
    TerminalShellOption,
};
use crate::network::proxy;
use crate::terminal::manager::resolve_shell;

pub(crate) const SYSTEM_PROXY_SETTINGS_KEY: &str = "system_proxy_settings";
pub(crate) const SYSTEM_LANGUAGE_SETTINGS_KEY: &str = "system_language_settings";
pub(crate) const SYSTEM_TERMINAL_SETTINGS_KEY: &str = "system_terminal_settings";
pub(crate) const LANGUAGE_SETTINGS_UPDATED_EVENT: &str = "app://language-settings-updated";
pub(crate) const TERMINAL_SETTINGS_UPDATED_EVENT: &str = "app://terminal-settings-updated";

pub(crate) const TERMINAL_SHELL_OPTION_SYSTEM: &str = "system";
pub(crate) const TERMINAL_SHELL_OPTION_CUSTOM: &str = "custom";

/// Trim, validate, and canonicalize proxy settings. Shared by the save path,
/// the load path, and the web handler so all three agree on what gets stored.
///
/// Enabling the proxy rewrites the address into one that carries an explicit
/// scheme (see [`proxy::normalize_proxy_url`]) — the stored value, the value
/// echoed back to the settings page, and the value exported to child processes
/// are then the same string. Because the load path normalizes too, a row saved
/// by an older build with a bare `host:port` heals on read; no migration.
pub(crate) fn normalize_proxy_settings(
    settings: SystemProxySettings,
) -> Result<SystemProxySettings, AppCommandError> {
    if !settings.enabled {
        let proxy_url = settings
            .proxy_url
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);

        return Ok(SystemProxySettings {
            enabled: false,
            proxy_url,
        });
    }

    let proxy_url = settings
        .proxy_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            AppCommandError::configuration_missing("Proxy URL is required when proxy is enabled")
        })?;

    Ok(SystemProxySettings {
        enabled: true,
        proxy_url: Some(proxy::normalize_proxy_url(proxy_url)?),
    })
}

pub(crate) async fn load_system_proxy_settings(
    conn: &DatabaseConnection,
) -> Result<SystemProxySettings, AppCommandError> {
    let raw = app_metadata_service::get_value(conn, SYSTEM_PROXY_SETTINGS_KEY)
        .await
        .map_err(AppCommandError::from)?;

    let Some(raw) = raw else {
        return Ok(SystemProxySettings::default());
    };

    let parsed = serde_json::from_str::<SystemProxySettings>(&raw).map_err(|e| {
        AppCommandError::configuration_invalid("Failed to parse stored proxy settings")
            .with_detail(e.to_string())
    })?;
    normalize_proxy_settings(parsed)
}

pub(crate) async fn load_system_language_settings(
    conn: &DatabaseConnection,
) -> Result<SystemLanguageSettings, AppCommandError> {
    let raw = app_metadata_service::get_value(conn, SYSTEM_LANGUAGE_SETTINGS_KEY)
        .await
        .map_err(AppCommandError::from)?;

    let Some(raw) = raw else {
        return Ok(SystemLanguageSettings::default());
    };

    serde_json::from_str::<SystemLanguageSettings>(&raw).map_err(|e| {
        AppCommandError::configuration_invalid("Failed to parse stored language settings")
            .with_detail(e.to_string())
    })
}

/// Whether `value` resolves to an executable on the current host. Used to
/// drive the "not installed" badge in the picker; never used to *block* a
/// selection — users may legitimately preconfigure a shell before installing it.
fn shell_exists(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return false;
    }

    let path = std::path::Path::new(trimmed);
    let looks_like_path = path.is_absolute()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || path.components().count() > 1;

    if looks_like_path {
        return path.is_file();
    }

    which::which(trimmed).is_ok()
}

/// Trim and drop empty-only. We deliberately do **not** filter by host
/// platform: the Settings UI's custom-path field lets users type any shell
/// they want, and silently rewriting their input is more confusing than
/// letting `terminal_spawn` surface the failure if the path is wrong.
pub(crate) fn normalize_terminal_settings(
    settings: SystemTerminalSettings,
) -> SystemTerminalSettings {
    SystemTerminalSettings {
        default_shell: settings
            .default_shell
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        // Nothing to canonicalize on a bool; carried explicitly so adding a
        // field here can never silently drop it back to the default.
        colorize_command_output: settings.colorize_command_output,
    }
}

/// Build the per-platform option list shown in the "default shell" picker.
/// The frontend renders these verbatim, looking each `label_key` up under its
/// `GeneralSettings` namespace — so adding a new shell here requires zero
/// frontend code changes (only a new translation key).
pub(crate) fn build_available_terminal_shells() -> AvailableTerminalShells {
    let mut options: Vec<TerminalShellOption> = Vec::new();

    options.push(TerminalShellOption {
        id: TERMINAL_SHELL_OPTION_SYSTEM.to_string(),
        label_key: "terminalSystemDefault".to_string(),
        value: None,
        // System default always "exists" — resolve_shell() has its own fallback chain.
        exists: true,
        accepts_custom_path: false,
    });

    if cfg!(target_os = "windows") {
        for (id, label_key) in [
            ("pwsh.exe", "terminalPowerShell7"),
            ("powershell.exe", "terminalWindowsPowerShell"),
            ("cmd.exe", "terminalCmd"),
        ] {
            options.push(TerminalShellOption {
                id: id.to_string(),
                label_key: label_key.to_string(),
                value: Some(id.to_string()),
                exists: shell_exists(id),
                accepts_custom_path: false,
            });
        }
    }

    options.push(TerminalShellOption {
        id: TERMINAL_SHELL_OPTION_CUSTOM.to_string(),
        label_key: "terminalShellCustom".to_string(),
        value: None,
        // The "custom" row itself is always available; the path the user
        // types is validated via probe_terminal_shell_path.
        exists: true,
        accepts_custom_path: true,
    });

    AvailableTerminalShells {
        options,
        resolved_shell: resolve_shell(),
    }
}

/// Probe whether a user-supplied shell path or command exists on the host.
/// Returns `false` for empty / whitespace-only input.
pub(crate) fn probe_terminal_shell_path_core(path: &str) -> bool {
    shell_exists(path)
}

pub(crate) async fn load_system_terminal_settings(
    conn: &DatabaseConnection,
) -> Result<SystemTerminalSettings, AppCommandError> {
    let raw = app_metadata_service::get_value(conn, SYSTEM_TERMINAL_SETTINGS_KEY)
        .await
        .map_err(AppCommandError::from)?;

    let Some(raw) = raw else {
        return Ok(SystemTerminalSettings::default());
    };

    let parsed = serde_json::from_str::<SystemTerminalSettings>(&raw).map_err(|e| {
        AppCommandError::configuration_invalid("Failed to parse stored terminal settings")
            .with_detail(e.to_string())
    })?;

    Ok(normalize_terminal_settings(parsed))
}

/// Load the persisted terminal settings into the live runtimes: the shell
/// selection into the ACP terminal runtime, and the command-color opt-in into
/// the launch env (`crate::acp::connection::set_force_command_color`).
///
/// This runs during app startup; a failure leaves the runtime on its system
/// fallback so a malformed old preference cannot prevent agents from running.
/// Both live values are applied from ONE load — they share a stored row, and
/// reading it twice would let a save land between the two reads.
pub async fn apply_persisted_terminal_settings(
    conn: &DatabaseConnection,
    config: &TerminalShellRuntimeConfig,
) {
    match load_system_terminal_settings(conn).await {
        Ok(settings) => {
            crate::acp::connection::set_force_command_color(settings.colorize_command_output);
            config.set(settings.default_shell).await;
        }
        // Both live values stay on their process defaults — system shell, and
        // color off. Naming only the shell here would send whoever reads this
        // log looking for a second, non-existent failure when the colored
        // transcript they opted into also fails to show up.
        Err(err) => tracing::warn!(
            "[settings] failed to load terminal settings (default shell, command color) for ACP runtime: {err}"
        ),
    }
}

/// Persist, apply, and broadcast the default shell in one path shared by the
/// desktop command and web handler.
pub(crate) async fn set_system_terminal_settings_core(
    conn: &DatabaseConnection,
    config: &TerminalShellRuntimeConfig,
    emitter: &crate::web::event_bridge::EventEmitter,
    settings: SystemTerminalSettings,
) -> Result<SystemTerminalSettings, AppCommandError> {
    let normalized = normalize_terminal_settings(settings);
    let serialized = serde_json::to_string(&normalized).map_err(|e| {
        AppCommandError::invalid_input("Failed to serialize terminal settings")
            .with_detail(e.to_string())
    })?;

    app_metadata_service::upsert_value(conn, SYSTEM_TERMINAL_SETTINGS_KEY, &serialized)
        .await
        .map_err(AppCommandError::from)?;

    // Update the shared handles before notifying the frontend, so an already
    // connected model can issue its next terminal request with the new shell.
    // The color flag only reaches a launch's env, so it lands on the NEXT
    // connection rather than the running one.
    crate::acp::connection::set_force_command_color(normalized.colorize_command_output);
    config.set(normalized.default_shell.clone()).await;
    crate::web::event_bridge::emit_event(
        emitter,
        TERMINAL_SETTINGS_UPDATED_EVENT,
        normalized.clone(),
    );

    Ok(normalized)
}

// --- Close window behavior ---

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_helpers::fresh_in_memory_db;
    use crate::web::event_bridge::EventEmitter;
    use std::collections::BTreeMap;

    /// Every terminal-settings save writes `FORCE_COMMAND_COLOR`, a PROCESS
    /// global — so two of these tests running concurrently (the default) would
    /// have one clobber the flag the other is about to assert on. The clobber
    /// is not hypothetical: `set_system_terminal_settings_core` awaits between
    /// storing the flag and returning, which is exactly where the other test's
    /// store lands. Anything that saves or applies terminal settings holds this
    /// first.
    static TERMINAL_SETTINGS_SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// Restores `FORCE_COMMAND_COLOR` on the way out, including on a panic —
    /// a test that left it set would make the *next* run of the "off by
    /// default" assertion fail for reasons that have nothing to do with the
    /// code under test.
    struct RestoreCommandColor(bool);

    impl RestoreCommandColor {
        fn capture() -> Self {
            Self(crate::acp::connection::force_command_color_enabled())
        }
    }

    impl Drop for RestoreCommandColor {
        fn drop(&mut self) {
            crate::acp::connection::set_force_command_color(self.0);
        }
    }

    /// The command-color variables a REAL launch env carries right now.
    ///
    /// The setting only matters if it survives the trip from the stored row
    /// through the process global into the env a spawn actually gets, and the
    /// step joining those — `merge_agent_env` reading the global — is the one
    /// place the pure-function tests in `acp::connection` cannot reach. Any
    /// launch would do; Antigravity's is the one exposed as a `pub fn`, and it
    /// merges through the same helper as every other agent.
    ///
    /// Returns the whole set rather than a yes/no so both directions are exact:
    /// "on" has to produce every variable (they cover disjoint decisions —
    /// `CLICOLOR` enables the BSD family, `CLICOLOR_FORCE` waives its `isatty`
    /// check, `FORCE_COLOR` covers the npm one, `TERM` feeds the terminfo lookup
    /// — so a launch carrying only some of them is a failure, not a partial
    /// success), and "off" has to produce none. A boolean over `all()` would let
    /// the off case pass while leaking one of them.
    fn launch_env_color_vars() -> BTreeMap<String, String> {
        crate::acp::connection::antigravity_launch_env(&BTreeMap::new(), None)
            .into_iter()
            .filter(|(key, _)| {
                matches!(
                    key.as_str(),
                    "CLICOLOR" | "CLICOLOR_FORCE" | "FORCE_COLOR" | "TERM"
                )
            })
            .collect()
    }

    fn expected_color_vars() -> BTreeMap<String, String> {
        [
            ("CLICOLOR", "1"),
            ("CLICOLOR_FORCE", "1"),
            ("FORCE_COLOR", "1"),
            ("TERM", "xterm-256color"),
        ]
        .into_iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect()
    }

    fn enabled_proxy(url: &str) -> SystemProxySettings {
        SystemProxySettings {
            enabled: true,
            proxy_url: Some(url.to_string()),
        }
    }

    fn normalized_url(url: &str) -> String {
        normalize_proxy_settings(enabled_proxy(url))
            .expect("proxy url should be accepted")
            .proxy_url
            .expect("enabled proxy keeps its url")
    }

    /// A scheme-less address is what a user actually types, and what used to
    /// reach `HTTP_PROXY` verbatim — killing every npm-based agent install with
    /// `ERR_INVALID_URL` while Zwiim's own reqwest calls kept working.
    #[test]
    fn scheme_less_proxy_addresses_gain_an_http_scheme() {
        assert_eq!(normalized_url("127.0.0.1:7890"), "http://127.0.0.1:7890");
        // Parses as a URL whose *scheme* is `localhost` — so "did it parse" is
        // not a usable test; only the missing host gives it away.
        assert_eq!(normalized_url("localhost:7890"), "http://localhost:7890");
        assert_eq!(
            normalized_url("proxy.corp.com:8080"),
            "http://proxy.corp.com:8080"
        );
        assert_eq!(
            normalized_url("user:pass@127.0.0.1:7890"),
            "http://user:pass@127.0.0.1:7890"
        );
        // An IPv6 literal keeps its brackets — without them the address is
        // indistinguishable from a host and a port.
        assert_eq!(normalized_url("[::1]:7890"), "http://[::1]:7890");
        assert_eq!(normalized_url("  127.0.0.1:7890  "), "http://127.0.0.1:7890");
    }

    /// The repaired value is the user's own string with a prefix, never the
    /// `url` crate's re-serialization — which would append a trailing slash and
    /// churn what the settings field shows back.
    #[test]
    fn normalizing_does_not_reserialize_the_address() {
        assert_eq!(normalized_url("127.0.0.1:7890/"), "http://127.0.0.1:7890/");
        assert_eq!(
            normalized_url("proxy.corp.com:8080/gateway"),
            "http://proxy.corp.com:8080/gateway"
        );
        assert_eq!(normalized_url("http://127.0.0.1:7890"), "http://127.0.0.1:7890");
    }

    /// Re-running normalization over its own output must be a no-op: the value
    /// is normalized once on save and again on env export.
    #[test]
    fn normalizing_is_idempotent() {
        for url in ["127.0.0.1:7890", "[::1]:7890", "socks5://127.0.0.1:1080"] {
            let once = normalized_url(url);
            assert_eq!(normalized_url(&once), once, "{url} re-normalized");
        }
    }

    /// An address that already names a scheme must survive untouched — most of
    /// all a socks proxy, which would stop working if rewritten to `http://`.
    #[test]
    fn proxy_addresses_with_a_scheme_are_left_alone() {
        for url in [
            "http://127.0.0.1:7890",
            "https://proxy.corp.com:8443",
            "socks5://127.0.0.1:1080",
            "socks5h://127.0.0.1:1080",
        ] {
            assert_eq!(normalized_url(url), url);
        }
    }

    /// The repair must not launder a malformed address into a parseable one:
    /// `http://` has a scheme separator but no host, so prefixing it would
    /// produce `http://http://` and quietly accept it.
    #[test]
    fn malformed_addresses_are_still_rejected() {
        for url in ["http://", "socks5://", "http://:7890"] {
            assert!(
                normalize_proxy_settings(enabled_proxy(url)).is_err(),
                "{url} should not be accepted"
            );
        }
    }

    #[test]
    fn enabling_the_proxy_still_requires_an_address() {
        for settings in [
            SystemProxySettings {
                enabled: true,
                proxy_url: None,
            },
            enabled_proxy("   "),
        ] {
            assert!(normalize_proxy_settings(settings).is_err());
        }
    }

    /// Disabling keeps the stored address as typed: it is only a remembered
    /// value at that point, not something exported to a child process.
    #[test]
    fn disabled_proxy_keeps_its_address_unchanged() {
        let normalized = normalize_proxy_settings(SystemProxySettings {
            enabled: false,
            proxy_url: Some("  127.0.0.1:7890  ".to_string()),
        })
        .expect("disabled settings never validate the url");

        assert!(!normalized.enabled);
        assert_eq!(normalized.proxy_url.as_deref(), Some("127.0.0.1:7890"));
    }

    /// What actually reaches `HTTP_PROXY` and every spawned agent.
    #[test]
    fn exported_env_value_carries_the_scheme() {
        assert_eq!(
            proxy::proxy_env_value(&enabled_proxy("127.0.0.1:7890")).expect("normalizes"),
            Some("http://127.0.0.1:7890".to_string())
        );
        assert_eq!(
            proxy::proxy_env_value(&SystemProxySettings {
                enabled: false,
                proxy_url: Some("127.0.0.1:7890".to_string()),
            })
            .expect("disabled is not an error"),
            None
        );
    }

    /// Rows written by a build that stored the address verbatim must heal on
    /// read, so startup exports a usable value without a migration.
    #[tokio::test]
    async fn stored_scheme_less_proxy_heals_on_load() {
        let db = fresh_in_memory_db().await;
        app_metadata_service::upsert_value(
            &db.conn,
            SYSTEM_PROXY_SETTINGS_KEY,
            r#"{"enabled":true,"proxy_url":"127.0.0.1:7890"}"#,
        )
        .await
        .expect("seed legacy proxy row");

        let loaded = load_system_proxy_settings(&db.conn)
            .await
            .expect("load proxy settings");

        assert!(loaded.enabled);
        assert_eq!(
            loaded.proxy_url.as_deref(),
            Some("http://127.0.0.1:7890"),
            "a legacy bare host:port must be repaired on read"
        );
    }

    #[tokio::test]
    async fn terminal_shell_setting_persists_and_updates_live_runtime() {
        let _serial = TERMINAL_SETTINGS_SERIAL.lock().await;
        let _restore = RestoreCommandColor::capture();
        let db = fresh_in_memory_db().await;
        let config = TerminalShellRuntimeConfig::new();

        let saved = set_system_terminal_settings_core(
            &db.conn,
            &config,
            &EventEmitter::Noop,
            SystemTerminalSettings {
                default_shell: Some("  pwsh.exe  ".to_string()),
                colorize_command_output: false,
            },
        )
        .await
        .expect("save terminal setting");

        assert_eq!(saved.default_shell.as_deref(), Some("pwsh.exe"));
        assert_eq!(config.snapshot().await.as_deref(), Some("pwsh.exe"));

        let restarted_config = TerminalShellRuntimeConfig::new();
        apply_persisted_terminal_settings(&db.conn, &restarted_config).await;
        assert_eq!(
            restarted_config.snapshot().await.as_deref(),
            Some("pwsh.exe")
        );
    }

    /// The command-color opt-in survives a save AND a restart, and reaches the
    /// launch env both times — a value that only persisted would leave every
    /// connection made before the next restart on the wrong setting.
    #[tokio::test]
    async fn colorize_command_output_persists_and_reaches_the_launch_env() {
        let _serial = TERMINAL_SETTINGS_SERIAL.lock().await;
        let _restore = RestoreCommandColor::capture();
        let db = fresh_in_memory_db().await;
        let config = TerminalShellRuntimeConfig::new();

        // Off is the default, and the whole point of the change — assert it
        // before anything writes, so a regression to "forced on" fails here.
        assert!(!crate::acp::connection::force_command_color_enabled());
        assert!(
            launch_env_color_vars().is_empty(),
            "a default launch must not force color"
        );

        let saved = set_system_terminal_settings_core(
            &db.conn,
            &config,
            &EventEmitter::Noop,
            SystemTerminalSettings {
                default_shell: None,
                colorize_command_output: true,
            },
        )
        .await
        .expect("save terminal setting");

        assert!(saved.colorize_command_output);
        assert!(crate::acp::connection::force_command_color_enabled());
        assert_eq!(
            launch_env_color_vars(),
            expected_color_vars(),
            "the save must reach a launch"
        );

        // A fresh process would start with the global at its `false` default;
        // the startup load is what has to put it back.
        crate::acp::connection::set_force_command_color(false);
        apply_persisted_terminal_settings(&db.conn, &config).await;
        assert!(crate::acp::connection::force_command_color_enabled());
        assert_eq!(
            launch_env_color_vars(),
            expected_color_vars(),
            "the restart must reach a launch"
        );

        let reloaded = load_system_terminal_settings(&db.conn)
            .await
            .expect("load terminal settings");
        assert!(reloaded.colorize_command_output);

        // `_restore` puts the process global back on the way out — it is
        // shared by every test in this binary, and a bare store at the end
        // would be skipped by any assertion above it that fails.
    }

    /// A row stored before the field existed must load as "off" rather than
    /// failing to parse (which would strand the user's shell choice too).
    #[tokio::test]
    async fn terminal_settings_row_without_the_color_field_loads_as_off() {
        let db = fresh_in_memory_db().await;
        app_metadata_service::upsert_value(
            &db.conn,
            SYSTEM_TERMINAL_SETTINGS_KEY,
            r#"{"default_shell":"pwsh.exe"}"#,
        )
        .await
        .expect("seed legacy terminal row");

        let loaded = load_system_terminal_settings(&db.conn)
            .await
            .expect("load terminal settings");

        assert_eq!(loaded.default_shell.as_deref(), Some("pwsh.exe"));
        assert!(!loaded.colorize_command_output);
    }
}

