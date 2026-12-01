//! The Host side of the Agents library (UI revamp H3).
//!
//! Two things live here. The ACP registry catalog: the Host fetches it (the
//! client never talks to the CDN), keeps it for [`FRESH_FOR`], and falls back
//! to the last copy it fetched, kept in memory and in the data directory, when
//! a fetch fails. And the environment values of custom agents: kept in the OS
//! keychain (or a headless Host's opted-in file store) under
//! `secret:agent:<id>:env:<KEY>`, while the `custom_agent` row keeps only the
//! key names. A value is never logged, never returned and never stored
//! anywhere else; it joins an agent's environment only at launch
//! ([`apply_env`]).

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use zeroize::Zeroizing;

use crate::acp::remote_registry::{self, RegistryCatalogAgent};
use crate::connectors::credentials::{Keychain, SecretStore};
use crate::models::agent::AgentType;

/// How long a fetched catalog is served before the next request fetches again.
pub const FRESH_FOR: Duration = Duration::from_secs(10 * 60);

/// The most environment variables one agent keeps.
pub const MAX_ENV_KEYS: usize = 32;

/// The longest environment value Zwiim keeps.
pub const MAX_ENV_VALUE_BYTES: usize = 8 * 1024;

/// Where the last fetched registry document is kept, in the data directory.
const CACHE_FILE: &str = "acp-registry.json";

/// The Agents library's dependencies, made once per Host
/// ([`crate::app_state::AppState::agent_library`]); tests make their own.
pub struct AgentLibrary {
    registry_url: String,
    cache_file: Option<PathBuf>,
    secrets: Arc<dyn SecretStore>,
    cached: tokio::sync::Mutex<Option<Cached>>,
    /// Held by each change to the added agents, so two never interleave.
    pub writes: tokio::sync::Mutex<()>,
}

struct Cached {
    text: String,
    fetched_at: DateTime<Utc>,
    /// When this process fetched it; `None` for a copy read back from disk,
    /// which is never fresh.
    at: Option<Instant>,
}

/// The registry's catalog as the Agents library shows it.
pub struct Catalog {
    pub agents: Vec<RegistryCatalogAgent>,
    pub fetched_at: DateTime<Utc>,
    /// Set when the fetch failed and this is the last copy: why, in words.
    pub stale: Option<String>,
}

/// Said when the registry can't be reached; the cause goes to the log.
pub const REGISTRY_UNREACHABLE: &str =
    "Couldn't reach the ACP registry. Check this Mac's connection and try again.";

impl AgentLibrary {
    pub fn new(
        registry_url: impl Into<String>,
        cache_file: Option<PathBuf>,
        secrets: Arc<dyn SecretStore>,
    ) -> Self {
        Self {
            registry_url: registry_url.into(),
            cache_file,
            secrets,
            cached: tokio::sync::Mutex::new(None),
            writes: tokio::sync::Mutex::new(()),
        }
    }

    /// The real registry and the OS keychain, the copy kept in `data_dir`.
    pub fn system(data_dir: &std::path::Path) -> Self {
        Self::new(
            remote_registry::REGISTRY_URL,
            Some(data_dir.join(CACHE_FILE)),
            Arc::new(Keychain),
        )
    }

    pub fn secrets(&self) -> &dyn SecretStore {
        self.secrets.as_ref()
    }

    /// The catalog: fresh from the last [`FRESH_FOR`], else fetched. A failed
    /// fetch answers with the last copy and says why (`stale`); with no copy
    /// at all it is [`REGISTRY_UNREACHABLE`]. `refresh` fetches regardless.
    pub async fn catalog(&self, refresh: bool) -> Result<Catalog, String> {
        let mut cached = self.cached.lock().await;
        if cached.is_none() {
            *cached = self.read_cache_file();
        }
        let fresh = cached
            .as_ref()
            .and_then(|c| c.at)
            .is_some_and(|at| at.elapsed() < FRESH_FOR);
        if fresh && !refresh {
            let c = cached.as_ref().expect("checked");
            return parse(c, None);
        }
        match remote_registry::fetch_registry_text(&self.registry_url).await {
            Ok(text) => {
                match remote_registry::catalog_from_text(&text) {
                    Ok(agents) => {
                        let fetched_at = Utc::now();
                        self.write_cache_file(&text);
                        *cached = Some(Cached {
                            text,
                            fetched_at,
                            at: Some(Instant::now()),
                        });
                        Ok(Catalog {
                            agents,
                            fetched_at,
                            stale: None,
                        })
                    }
                    Err(e) => {
                        tracing::warn!("[agent-library] the ACP registry sent a document Zwiim can't read: {e}");
                        fallback(
                            cached.as_ref(),
                            "The ACP registry sent a list Zwiim can't read.",
                        )
                    }
                }
            }
            Err(e) => {
                tracing::warn!("[agent-library] {e}");
                fallback(cached.as_ref(), REGISTRY_UNREACHABLE)
            }
        }
    }

    fn read_cache_file(&self) -> Option<Cached> {
        let path = self.cache_file.as_ref()?;
        let text = std::fs::read_to_string(path).ok()?;
        let fetched_at = std::fs::metadata(path)
            .and_then(|m| m.modified())
            .map(DateTime::<Utc>::from)
            .unwrap_or_else(|_| Utc::now());
        Some(Cached {
            text,
            fetched_at,
            at: None,
        })
    }

    fn write_cache_file(&self, text: &str) {
        let Some(path) = self.cache_file.as_ref() else {
            return;
        };
        if let Err(e) = std::fs::write(path, text) {
            tracing::warn!("[agent-library] couldn't keep the registry list: {e}");
        }
    }
}

fn parse(cached: &Cached, stale: Option<&str>) -> Result<Catalog, String> {
    let agents = remote_registry::catalog_from_text(&cached.text).map_err(|e| {
        tracing::warn!("[agent-library] the kept registry list is unreadable: {e}");
        REGISTRY_UNREACHABLE.to_string()
    })?;
    Ok(Catalog {
        agents,
        fetched_at: cached.fetched_at,
        stale: stale.map(str::to_string),
    })
}

fn fallback(cached: Option<&Cached>, why: &str) -> Result<Catalog, String> {
    match cached {
        Some(c) => parse(c, Some(why)),
        None => Err(why.to_string()),
    }
}

// ─── environment values ─────────────────────────────────────────────────

/// The keychain name of one of an agent's environment values (stored under
/// `secret:` like every named secret, so `secret:agent:<id>:env:<KEY>`).
pub fn secret_name(agent_id: &str, key: &str) -> String {
    format!("agent:{agent_id}:env:{key}")
}

/// A variable name a shell would take: a letter or `_`, then letters, digits
/// and `_`, at most 128 of them.
pub fn valid_env_key(key: &str) -> bool {
    let mut chars = key.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && key.len() <= 128
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Why an agent's environment was not saved. Never carries a value.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum EnvError {
    #[error("{0:?} isn't a variable name: use letters, digits and _, starting with a letter or _")]
    InvalidKey(String),
    #[error("enter a value for {0}")]
    MissingValue(String),
    #[error("the value for {0} is too long")]
    TooLong(String),
    #[error("an agent keeps at most {MAX_ENV_KEYS} environment variables")]
    TooMany,
    #[error("the keychain is unavailable")]
    Store,
}

/// Check an environment change before anything is written. `next` maps each
/// key the agent keeps to its new value, or `None` to keep the stored one;
/// a key left out is removed.
pub fn check_env(
    previous: &[String],
    next: &BTreeMap<String, Option<Zeroizing<String>>>,
) -> Result<(), EnvError> {
    if next.len() > MAX_ENV_KEYS {
        return Err(EnvError::TooMany);
    }
    for (key, value) in next {
        if !valid_env_key(key) {
            return Err(EnvError::InvalidKey(key.clone()));
        }
        match value {
            None if !previous.contains(key) => return Err(EnvError::MissingValue(key.clone())),
            Some(v) if v.is_empty() => return Err(EnvError::MissingValue(key.clone())),
            Some(v) if v.len() > MAX_ENV_VALUE_BYTES || v.contains('\0') => {
                return Err(EnvError::TooLong(key.clone()))
            }
            _ => {}
        }
    }
    Ok(())
}

/// The stored values a change would overwrite (kept names given a new
/// value), read before it is written so a failure can put them back.
pub fn overwritten(
    store: &dyn SecretStore,
    agent_id: &str,
    previous: &[String],
    next: &BTreeMap<String, Option<Zeroizing<String>>>,
) -> Vec<(String, Zeroizing<String>)> {
    next.iter()
        .filter(|(key, value)| value.is_some() && previous.contains(key))
        .filter_map(|(key, _)| {
            let value = store.get(&secret_name(agent_id, key)).ok().flatten()?;
            Some((key.clone(), Zeroizing::new(value)))
        })
        .collect()
}

/// Put back values [`overwritten`] read. Best effort, logged by name only.
pub fn restore_env(store: &dyn SecretStore, agent_id: &str, kept: &[(String, Zeroizing<String>)]) {
    for (key, value) in kept {
        if let Err(e) = store.set(&secret_name(agent_id, key), value) {
            tracing::warn!("[agent-library] couldn't restore {key} for {agent_id}: {e}");
        }
    }
}

/// Write the new values of a checked change ([`check_env`]) and return the
/// key names the row keeps, sorted. A write that fails takes back the values
/// this call added under new names and restores the ones it replaced, so
/// nothing changes.
pub fn write_env(
    store: &dyn SecretStore,
    agent_id: &str,
    previous: &[String],
    next: &BTreeMap<String, Option<Zeroizing<String>>>,
) -> Result<Vec<String>, EnvError> {
    let kept = overwritten(store, agent_id, previous, next);
    let mut added = Vec::new();
    for (key, value) in next {
        let Some(value) = value else { continue };
        if let Err(e) = store.set(&secret_name(agent_id, key), value) {
            tracing::warn!("[agent-library] couldn't keep {key} for {agent_id}: {e}");
            forget_env(store, agent_id, &added);
            restore_env(store, agent_id, &kept);
            return Err(EnvError::Store);
        }
        if !previous.contains(key) {
            added.push(key.clone());
        }
    }
    Ok(next.keys().cloned().collect())
}

/// Delete `keys`' values from the keychain. Best effort: a value that won't go
/// is logged by name and left.
pub fn forget_env(store: &dyn SecretStore, agent_id: &str, keys: &[String]) {
    for key in keys {
        if let Err(e) = store.delete(&secret_name(agent_id, key)) {
            tracing::warn!("[agent-library] couldn't delete {key} for {agent_id}: {e}");
        }
    }
}

/// At launch: add a custom agent's environment values, read from `store`
/// under the names its definition keeps. A value that can't be read is left
/// out, logged by name only.
pub fn apply_env_from(
    store: &dyn SecretStore,
    agent: AgentType,
    env: &mut BTreeMap<String, String>,
) {
    let Some(id) = agent.custom_id() else { return };
    for key in crate::acp::custom_registry::env_keys_of(id) {
        match store.get(&secret_name(id, &key)) {
            Ok(Some(value)) => {
                env.insert(key, value);
            }
            Ok(None) => tracing::warn!("[agent-library] {id} has no value for {key}"),
            Err(e) => tracing::warn!("[agent-library] couldn't read {key} for {id}: {e}"),
        }
    }
}

/// [`apply_env_from`] the Host's keychain.
pub fn apply_env(agent: AgentType, env: &mut BTreeMap<String, String>) {
    apply_env_from(&Keychain, agent, env);
}

#[cfg(test)]
pub(crate) mod tests;
