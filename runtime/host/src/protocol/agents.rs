//! The Agents library's operations (revision 58, UI revamp H3):
//! `agent.registry`, `agent.add_from_registry`, `agent.save_custom` and
//! `agent.remove_custom`.
//!
//! Adding or changing an agent decides what program the Host runs, so every
//! one of them is the Host operator's alone, like `agent.setup` and the
//! agents' sign-in (`web::auth::require_local_authority`; see the router).
//! Environment values come in on `agent.save_custom` and never go out: no
//! response, event, log line or error carries one.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::{extract::Extension, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::error::{ZJson, ZwiimError};
use crate::acp::custom_registry::{
    self, CommandSpec, CustomAgentDef, CustomAgentSource, CustomAgentSpec, CustomDistributionKind,
};
use crate::agent_library::{self, EnvError};
use crate::app_state::AppState;
use crate::commands::custom_agents as custom_commands;
use crate::db::service::custom_agent_service;
use crate::models::agent::{is_valid_custom_agent_id, AgentType};

type ZResult<T> = Result<Json<T>, ZwiimError>;

/// The longest name an agent takes.
const MAX_NAME_CHARS: usize = 64;
/// The longest command or argument.
const MAX_ARG_CHARS: usize = 1024;
/// The most arguments.
const MAX_ARGS: usize = 64;

fn db_error(e: crate::db::error::DbError) -> ZwiimError {
    ZwiimError::from(crate::app_error::AppCommandError::from(e))
}

/// One registry entry the library can add.
#[derive(Serialize)]
pub struct RegistryEntry {
    pub registry_id: String,
    pub name: String,
    pub description: String,
    pub version: Option<String>,
    /// Who makes it.
    pub authors: Vec<String>,
    pub website: Option<String>,
    pub repository: Option<String>,
    pub license: Option<String>,
    /// Already one of this Host's agents.
    pub added: bool,
    /// It publishes something this Mac can run.
    pub runs_here: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RegistryParams {
    /// Fetch again even when the kept list is fresh.
    #[serde(default)]
    pub refresh: bool,
}

/// `agent.registry`: the ACP registry's agents, without the ones Zwiim ships.
pub async fn agent_registry(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<RegistryParams>,
) -> ZResult<Value> {
    let library = state.agent_library().await;
    let catalog = library
        .catalog(p.refresh)
        .await
        .map_err(ZwiimError::registry_unavailable)?;
    // Added from the registry, not an agent of the person's own that has the same id.
    let added: Vec<String> = custom_agent_service::list(&state.db.conn)
        .await
        .map_err(db_error)?
        .into_iter()
        .filter(|row| row.source == CustomAgentSource::Registry.as_str())
        .map(|row| row.registry_id)
        .collect();
    let agents: Vec<RegistryEntry> = catalog
        .agents
        .into_iter()
        .filter(|a| !a.builtin)
        .map(|a| RegistryEntry {
            added: added.contains(&a.registry_id),
            runs_here: a.supported_on_platform,
            registry_id: a.registry_id,
            name: a.name,
            description: a.description,
            version: a.version,
            authors: a.authors,
            website: a.website,
            repository: a.repository,
            license: a.license,
        })
        .collect();
    Ok(Json(json!({
        "agents": agents,
        "fetched_at": catalog.fetched_at,
        "stale": catalog.stale,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AddFromRegistryParams {
    pub registry_id: String,
}

/// `agent.add_from_registry`: add a registry agent by its id. Adding one
/// that is already added answers with it.
pub async fn agent_add_from_registry(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<AddFromRegistryParams>,
) -> ZResult<Value> {
    let library = state.agent_library().await;
    let _writing = library.writes.lock().await;
    let catalog = library
        .catalog(false)
        .await
        .map_err(ZwiimError::registry_unavailable)?;
    let entry = catalog
        .agents
        .iter()
        .find(|a| a.registry_id == p.registry_id)
        .ok_or_else(|| ZwiimError::not_found("The ACP registry doesn't list that agent"))?;
    if entry.builtin {
        return Err(ZwiimError::invalid_input(format!(
            "Zwiim already comes with {}",
            entry.name
        )));
    }
    let agent = AgentType::custom(&entry.registry_id)
        .ok_or_else(|| ZwiimError::invalid_input("Zwiim can't use that agent's id"))?;
    let existing = custom_agent_service::get(&state.db.conn, &entry.registry_id)
        .await
        .map_err(db_error)?;
    match existing {
        Some(row) if row.source == CustomAgentSource::Registry.as_str() => {
            return Ok(Json(json!({ "agent": agent })));
        }
        Some(_) => {
            return Err(ZwiimError::already_exists(format!(
                "One of your own agents already uses the id {}; rename or remove it first",
                entry.registry_id
            )))
        }
        None => {}
    }
    if !entry.supported_on_platform {
        return Err(ZwiimError::invalid_input(format!(
            "{} doesn't publish a version for this Mac",
            entry.name
        )));
    }
    custom_commands::add_registry_entry_core(entry, None, &state.db, &state.emitter)
        .await
        .map_err(|e| ZwiimError::invalid_input(e.to_string()))?;
    crate::adapters::announce_change();
    Ok(Json(json!({ "agent": agent })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SaveCustomParams {
    /// The agent to change; a new one when absent.
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    /// The program: a name on this Mac's PATH, or a full path. Required for
    /// a new agent; kept when absent. Never for a registry agent.
    #[serde(default)]
    pub command: Option<String>,
    /// Its arguments; kept when absent. Never for a registry agent.
    #[serde(default)]
    pub args: Option<Vec<String>>,
    /// Every variable the agent keeps, each with its new value or `null` to
    /// keep the stored one; a variable left out is removed. Absent keeps
    /// them all.
    #[serde(default)]
    pub env: Option<BTreeMap<String, Option<String>>>,
    /// Give it Zwiim's tools (zwiim-mcp); on for a new agent, kept when
    /// absent.
    #[serde(default)]
    pub supports_mcp: Option<bool>,
}

fn one_line(what: &str, value: &str, max: usize) -> Result<(), ZwiimError> {
    if value.chars().count() > max {
        return Err(ZwiimError::invalid_input(format!(
            "{what} is too long (at most {max} characters)"
        )));
    }
    if value.chars().any(char::is_control) {
        return Err(ZwiimError::invalid_input(format!(
            "{what} must be one line"
        )));
    }
    Ok(())
}

fn env_error(e: EnvError) -> ZwiimError {
    match e {
        EnvError::Store => ZwiimError::keychain_unavailable(),
        other => ZwiimError::invalid_input(capitalize(&other.to_string())),
    }
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// What every id of a person's own agent starts with, so it never takes an id
/// the ACP registry has or may list later.
const OWN_ID_PREFIX: &str = "my-";

/// An id for a new agent named `name`: `my-` and its name in lowercase words
/// joined by `-`, unique on this Host and never a bundled agent's.
fn new_id(name: &str, taken: &[String]) -> String {
    let mut base = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c.to_ascii_lowercase());
        } else if !base.ends_with('-') && !base.is_empty() {
            base.push('-');
        }
    }
    let mut base = base.trim_end_matches('-').to_string();
    base.truncate(48);
    if base.is_empty() {
        base = "agent".into();
    }
    if !base.starts_with(OWN_ID_PREFIX) {
        base = format!("{OWN_ID_PREFIX}{base}");
    }
    let usable = |id: &str| {
        is_valid_custom_agent_id(id)
            && !crate::acp::remote_registry::is_builtin_registry_id(id)
            && !taken.iter().any(|t| t == id)
    };
    if usable(&base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|id| usable(id))
        .expect("some suffix is free")
}

/// `agent.save_custom`: add an agent that runs the person's own command, or
/// change one of this Host's added agents. Environment values go to the
/// keychain; the agent keeps only their names.
pub async fn agent_save_custom(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<SaveCustomParams>,
) -> ZResult<Value> {
    let SaveCustomParams {
        id,
        name,
        command,
        args,
        env,
        supports_mcp,
    } = p;
    // Held from here so a half-typed value never outlives this request.
    let env: Option<BTreeMap<String, Option<Zeroizing<String>>>> = env.map(|m| {
        m.into_iter()
            .map(|(k, v)| (k.trim().to_string(), v.map(Zeroizing::new)))
            .collect()
    });
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(ZwiimError::invalid_input("Give the agent a name"));
    }
    one_line("The name", &name, MAX_NAME_CHARS)?;
    let command = command.map(|c| c.trim().to_string());
    if let Some(command) = &command {
        if command.is_empty() {
            return Err(ZwiimError::invalid_input(
                "Enter the command that starts the agent",
            ));
        }
        one_line("The command", command, MAX_ARG_CHARS)?;
    }
    if let Some(args) = &args {
        if args.len() > MAX_ARGS {
            return Err(ZwiimError::invalid_input(format!(
                "An agent takes at most {MAX_ARGS} arguments"
            )));
        }
        for arg in args {
            one_line("An argument", arg, MAX_ARG_CHARS)?;
        }
    }

    let library = state.agent_library().await;
    let _writing = library.writes.lock().await;
    let rows = custom_agent_service::list(&state.db.conn)
        .await
        .map_err(db_error)?;
    let stored = match &id {
        Some(id) => {
            let row = rows
                .iter()
                .find(|r| &r.registry_id == id)
                .ok_or_else(|| ZwiimError::not_found("No such agent"))?;
            Some(custom_agent_service::def_from_model(row).ok_or_else(|| {
                ZwiimError::invalid_input(
                    "That agent's saved definition is unreadable; remove it and add it again",
                )
            })?)
        }
        None => None,
    };

    let mut def = match stored {
        Some(mut def) if def.source == CustomAgentSource::Registry => {
            if command.is_some() || args.is_some() {
                return Err(ZwiimError::invalid_input(
                    "An agent from the ACP registry runs what the registry says; only its name, environment and tools change",
                ));
            }
            def.name = name;
            def
        }
        Some(mut def) => {
            def.name = name;
            if command.is_some() || args.is_some() {
                let (old_cmd, old_args) = match &def.spec.command {
                    Some(c) => (c.cmd.clone(), c.args.clone()),
                    None => (String::new(), Vec::new()),
                };
                let cmd = command.unwrap_or(old_cmd);
                if cmd.is_empty() {
                    return Err(ZwiimError::invalid_input(
                        "Enter the command that starts the agent",
                    ));
                }
                def.distribution_kind = CustomDistributionKind::Command;
                def.spec = CustomAgentSpec {
                    command: Some(CommandSpec {
                        cmd,
                        args: args.unwrap_or(old_args),
                    }),
                    env_keys: def.spec.env_keys,
                    ..Default::default()
                };
            }
            def
        }
        None => {
            let Some(cmd) = command else {
                return Err(ZwiimError::invalid_input(
                    "Enter the command that starts the agent",
                ));
            };
            let taken: Vec<String> = rows.iter().map(|r| r.registry_id.clone()).collect();
            CustomAgentDef {
                registry_id: new_id(&name, &taken),
                name,
                description: String::new(),
                version: String::new(),
                distribution_kind: CustomDistributionKind::Command,
                spec: CustomAgentSpec {
                    command: Some(CommandSpec {
                        cmd,
                        args: args.unwrap_or_default(),
                    }),
                    ..Default::default()
                },
                icon_url: None,
                skills_shared_store: false,
                skills_dir: None,
                source: CustomAgentSource::Manual,
                version_probe: None,
                supports_mcp: true,
            }
        }
    };
    if let Some(on) = supports_mcp {
        def.supports_mcp = on;
    }
    let agent = AgentType::custom(&def.registry_id)
        .ok_or_else(|| ZwiimError::invalid_input("Zwiim can't use that agent's id"))?;

    // Checked whole before a value is written.
    let previous = def.spec.env_keys.clone();
    if let Some(env) = &env {
        agent_library::check_env(&previous, env).map_err(env_error)?;
    }
    custom_registry::validate(&def)
        .map_err(|e| ZwiimError::invalid_input(capitalize(&e.to_string())))?;

    let secrets = library.secrets();
    // The values this save replaces, to put back if the row can't be saved.
    let replaced = match &env {
        Some(env) => agent_library::overwritten(secrets, &def.registry_id, &previous, env),
        None => Vec::new(),
    };
    if let Some(env) = &env {
        def.spec.env_keys = agent_library::write_env(secrets, &def.registry_id, &previous, env)
            .map_err(env_error)?;
    }
    if let Err(e) =
        custom_commands::acp_save_custom_agent_core(def.clone(), &state.db, &state.emitter).await
    {
        // The row didn't change: take back the values only it would have named.
        let added: Vec<String> = def
            .spec
            .env_keys
            .iter()
            .filter(|k| !previous.contains(k))
            .cloned()
            .collect();
        agent_library::forget_env(secrets, &def.registry_id, &added);
        agent_library::restore_env(secrets, &def.registry_id, &replaced);
        return Err(ZwiimError::invalid_input(capitalize(&e.to_string())));
    }
    let removed: Vec<String> = previous
        .iter()
        .filter(|k| !def.spec.env_keys.contains(k))
        .cloned()
        .collect();
    agent_library::forget_env(secrets, &def.registry_id, &removed);
    crate::adapters::announce_change();
    Ok(Json(json!({ "agent": agent })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoveCustomParams {
    pub id: String,
}

/// `agent.remove_custom`: remove an added agent and its keychain values. Its
/// chats stay; its running sessions end.
pub async fn agent_remove_custom(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<RemoveCustomParams>,
) -> ZResult<Value> {
    let library = state.agent_library().await;
    let _writing = library.writes.lock().await;
    let row = custom_agent_service::get(&state.db.conn, &p.id)
        .await
        .map_err(db_error)?
        .ok_or_else(|| ZwiimError::not_found("No such agent"))?;
    if let Some(agent) = AgentType::custom(&row.registry_id) {
        state
            .connection_manager
            .disconnect_by_agent_type(agent)
            .await;
    }
    custom_commands::acp_delete_custom_agent_core(
        row.registry_id.clone(),
        false,
        &state.db,
        &state.emitter,
        library.secrets(),
    )
    .await
    .map_err(|e| {
        tracing::warn!("[agent-library] couldn't remove {}: {e}", row.registry_id);
        ZwiimError::internal()
    })?;
    crate::adapters::announce_change();
    Ok(Json(json!({})))
}

/// What `agent.list` says of an added agent, beside its row.
#[derive(Serialize)]
pub struct CustomDefinition {
    pub description: String,
    /// The program it runs and its arguments, as launched.
    pub command: String,
    pub args: Vec<String>,
    /// The names of its environment variables; never their values.
    pub env: Vec<String>,
    /// Zwiim's tools (zwiim-mcp) are given to it.
    pub supports_mcp: bool,
}

/// The `agent.list` fields of a custom agent: `source` and its definition.
pub(crate) fn custom_fields(agent: AgentType) -> (Option<&'static str>, Option<CustomDefinition>) {
    let Some(id) = agent.custom_id() else {
        return (None, None);
    };
    let source = custom_registry::source_of(id).map(|s| s.as_str());
    let Some(meta) = custom_registry::get(id) else {
        return (source, None);
    };
    use crate::acp::registry::AgentDistribution;
    let (command, args) = match meta.distribution {
        AgentDistribution::Npx { cmd, args, .. } | AgentDistribution::Binary { cmd, args, .. } => {
            (cmd, args)
        }
        AgentDistribution::Uvx { cmd, args, .. } => (cmd, args),
    };
    (
        source,
        Some(CustomDefinition {
            description: meta.description.to_string(),
            command: command.to_string(),
            args: args.iter().map(|a| a.to_string()).collect(),
            env: custom_registry::env_keys_of(id),
            supports_mcp: meta.supports_mcp,
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::new_id;

    #[test]
    fn a_new_agents_id_comes_from_its_name_and_never_takes_another() {
        assert_eq!(new_id("My Agent!", &[]), "my-agent");
        assert_eq!(new_id("  ", &[]), "my-agent");
        assert_eq!(new_id("My agent", &["my-agent".into()]), "my-agent-2");
        // Never an id the ACP registry has (or may list later), nor a bundled one.
        assert_eq!(new_id("Goose", &[]), "my-goose");
        assert_eq!(new_id("Cursor", &[]), "my-cursor");
        assert_eq!(new_id("Codex", &[]), "my-codex");
    }
}
