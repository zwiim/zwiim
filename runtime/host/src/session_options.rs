//! Zwiim session options: the model / effort / modes view of an agent's
//! native ACP config options.
//!
//! Zwiim keeps no model catalog of its own. `model` and `effort` pass the
//! agent's own values and labels through (the ACP `model` and `thought_level`
//! config-option categories). `modes` is the agent's own mode list (its `mode`
//! config-option category, else its ACP session modes), by native id, label
//! and description, each value carrying the agent's `_meta.kind` tag
//! (`standard`, `plan`, `auto_review`, `full_access`, …) as-is. Host rules key
//! on that kind: a new or idle session starts out of plan and full access, a
//! new Claude chat starts on Manual, plan approval moves to full access, and
//! git refuses changes while planning. `plan` is Codex's separate
//! `collaboration_mode` plan switch. `fast` passes through the agent's boolean
//! `fast` option (Claude's fast mode), which only some models offer.
//!
//! Chosen native values are persisted per session in `app_metadata` and handed
//! back to the agent as preferred values whenever the session's agent is
//! respawned (idle sweep, crash, host restart). Native option ids stay inside
//! this module and the ACP runtime; the boundary sees only mode ids and values.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use sea_orm::DatabaseConnection;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast::error::RecvError;

use crate::acp::manager::ConnectionManager;
use crate::acp::plan_approval::CLAUDE_EXIT_PLAN_DEFAULT;
use crate::acp::types::{
    AcpEvent, ConnectionStatus, SessionConfigKindInfo, SessionConfigOptionInfo,
    SessionConfigSelectInfo, SessionConfigSelectOptionInfo, SessionModeStateInfo,
};
use crate::app_state::AppState;
use crate::db::entities::conversation;
use crate::db::service::app_metadata_service;
use crate::models::agent::AgentType;
use crate::protocol::error::ZwiimError;

const MODE_CATEGORY: &str = "mode";
const MODEL_CATEGORY: &str = "model";
const EFFORT_CATEGORY: &str = "thought_level";
/// A select of the speeds the current model supports (codex-acp 2.16's
/// `fast-mode`: Standard / Fast / Ultrafast). An `off` / `on` select tagged
/// `speed` (Claude's `fast`) is the Fast switch, not a speed.
const SPEED_CATEGORY: &str = "speed";
/// Codex keeps plan on its own select, separate from the permission mode.
const COLLABORATION_ID: &str = "collaboration_mode";
const FAST_ID: &str = "fast";
pub(crate) const PLAN: &str = "plan";
const STANDARD: &str = "standard";
pub(crate) const FULL_ACCESS: &str = "full_access";
/// Id of the mode select Zwiim builds from an agent's ACP session modes
/// (`session/set_mode`) when the agent has no `mode` config option. Never sent
/// to the agent as a config option.
pub(crate) const ACP_MODE_ID: &str = "zwiim.acp_mode";
/// codex-acp 2.x's "Workspace access" preset: workspace-write sandbox with the
/// user approving, which 1.x called `read-only`. 2.x's `read-only` is a real
/// read-only sandbox, so it must not be where `normal` lands.
const CODEX_WORKSPACE_WRITE: &str = "workspace-write";

// ─── Boundary shape ───────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OptionValue {
    pub value: String,
    pub label: String,
    pub description: Option<String>,
}

/// A select passed through from the agent: its current value and every value
/// it offers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChoiceOption {
    pub current: String,
    pub values: Vec<OptionValue>,
}

/// One of the agent's own modes. `kind` is the agent's `_meta.kind` tag
/// (`standard`, `plan`, `auto_review`, `full_access`, …) passed through as-is,
/// `None` when the agent sends none.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModeValue {
    pub value: String,
    pub label: String,
    pub description: Option<String>,
    pub kind: Option<String>,
}

/// The agent's own mode list: its current mode and every mode it offers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModesOption {
    pub current: String,
    pub values: Vec<ModeValue>,
    /// The mode that asks before acting, which "Ask first again" and leaving
    /// plan go to: Codex's Workspace access, else the agent's first
    /// `standard` mode, else its first that is neither plan nor full access.
    pub ask_first: Option<String>,
}

/// What a client may choose for a session. An option the agent does not
/// offer is `null`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SessionOptions {
    pub model: Option<ChoiceOption>,
    pub effort: Option<ChoiceOption>,
    /// The agent's own speeds for the current model, under its names; `None`
    /// when the model offers none.
    #[serde(default)]
    pub speed: Option<ChoiceOption>,
    /// The agent's own modes, by their native ids.
    pub modes: Option<ModesOption>,
    /// Whether Codex's separate plan switch is on; `None` without one.
    #[serde(default)]
    pub plan: Option<bool>,
    /// Whether fast mode is on.
    #[serde(default)]
    pub fast: Option<bool>,
    /// Whether `session.revert` can rewind this session's chat as well as its
    /// files. Set where the session's agent is known; absent elsewhere, so a
    /// client keeps the last value it was told.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_rewind_chat: Option<bool>,
}

/// A requested change; absent fields are left alone.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OptionsRequest {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    /// One of the agent's own speeds, by its value.
    #[serde(default)]
    pub speed: Option<String>,
    /// One of the agent's own modes, by its native id.
    #[serde(default)]
    pub mode_id: Option<String>,
    /// Codex's plan switch.
    #[serde(default)]
    pub plan: Option<bool>,
    #[serde(default)]
    pub fast: Option<bool>,
}

impl OptionsRequest {
    pub fn is_empty(&self) -> bool {
        self.model.is_none()
            && self.effort.is_none()
            && self.speed.is_none()
            && self.mode_id.is_none()
            && self.plan.is_none()
            && self.fast.is_none()
    }
}

// ─── Native → generic ────────────────────────────────────────────────────

struct Select<'a> {
    id: &'a str,
    select: &'a SessionConfigSelectInfo,
}

impl<'a> Select<'a> {
    fn values(&self) -> impl Iterator<Item = &'a SessionConfigSelectOptionInfo> {
        self.select
            .options
            .iter()
            .chain(self.select.groups.iter().flat_map(|g| g.options.iter()))
    }

    fn find(&self, value: &str) -> Option<&'a SessionConfigSelectOptionInfo> {
        self.values().find(|v| v.value == value)
    }

    fn current(&self) -> &'a str {
        &self.select.current_value
    }

    fn current_kind(&self) -> Option<&'a str> {
        self.find(self.current()).and_then(|v| v.kind.as_deref())
    }

    fn by_kind(&self, kind: &str) -> Option<&'a SessionConfigSelectOptionInfo> {
        self.values().find(|v| v.kind.as_deref() == Some(kind))
    }

    fn choice(&self) -> ChoiceOption {
        ChoiceOption {
            current: self.current().to_string(),
            values: self
                .values()
                .map(|v| OptionValue {
                    value: v.value.clone(),
                    label: v.name.clone(),
                    description: v.description.clone(),
                })
                .collect(),
        }
    }

    /// The agent's own mode list; `None` when it lists no values.
    fn modes(&self) -> Option<ModesOption> {
        let values: Vec<ModeValue> = self
            .values()
            .map(|v| ModeValue {
                value: v.value.clone(),
                label: v.name.clone(),
                description: v.description.clone(),
                kind: v.kind.clone(),
            })
            .collect();
        (!values.is_empty()).then(|| ModesOption {
            current: self.current().to_string(),
            values,
            ask_first: None,
        })
    }
}

fn select_where<'a>(
    options: &'a [SessionConfigOptionInfo],
    pred: impl Fn(&SessionConfigOptionInfo) -> bool,
) -> Option<Select<'a>> {
    options.iter().find(|o| pred(o)).and_then(|o| match &o.kind {
        SessionConfigKindInfo::Select(select) => Some(Select { id: &o.id, select }),
        SessionConfigKindInfo::Boolean(_) => None,
    })
}

/// An on/off switch passed through from the agent: an ACP boolean, or the
/// `off` / `on` select an adapter sends a client that does not advertise
/// boolean config options (Zwiim does not).
struct Toggle<'a> {
    id: &'a str,
    current: bool,
    /// Whether it is an `off` / `on` select rather than a boolean.
    on_off: bool,
}

impl Toggle<'_> {
    /// The native value that turns it `on` or off.
    fn value(&self, on: bool) -> &'static str {
        match (self.on_off, on) {
            (true, true) => ON,
            (true, false) => OFF,
            (false, on) => encoded(on),
        }
    }
}

const ON: &str = "on";
const OFF: &str = "off";

/// Whether `option` is an `off` / `on` select: a switch, not a choice.
fn is_on_off(option: &SessionConfigOptionInfo) -> bool {
    match &option.kind {
        SessionConfigKindInfo::Select(select) => {
            let mut values: Vec<&str> = select
                .options
                .iter()
                .chain(select.groups.iter().flat_map(|g| g.options.iter()))
                .map(|v| v.value.as_str())
                .collect();
            values.sort_unstable();
            values == [OFF, ON]
        }
        SessionConfigKindInfo::Boolean(_) => false,
    }
}

/// `option` as a switch, when it is one.
fn as_toggle(option: &SessionConfigOptionInfo) -> Option<Toggle<'_>> {
    match &option.kind {
        SessionConfigKindInfo::Boolean(b) => Some(Toggle {
            id: &option.id,
            current: b.current_value,
            on_off: false,
        }),
        SessionConfigKindInfo::Select(select) if is_on_off(option) => Some(Toggle {
            id: &option.id,
            current: select.current_value == ON,
            on_off: true,
        }),
        SessionConfigKindInfo::Select(_) => None,
    }
}

/// The agent's fast-mode switch, by its own id: the switch `fast` (Claude:
/// an `off` / `on` select from claude-agent-acp, a boolean where an adapter
/// sends one), else the first switch tagged `speed` (codex-acp ≤ 2.15's
/// `fast-mode`). A `speed` select with real choices is the Speed row.
fn fast_toggle(options: &[SessionConfigOptionInfo]) -> Option<Toggle<'_>> {
    let switches = || options.iter().filter_map(|o| as_toggle(o).map(|t| (o, t)));
    switches()
        .find(|(o, _)| o.id == FAST_ID)
        .or_else(|| switches().find(|(o, _)| o.category.as_deref() == Some(SPEED_CATEGORY)))
        .map(|(_, t)| t)
}

/// A boolean's native value, as ACP config sets carry it.
fn encoded(on: bool) -> &'static str {
    if on { "true" } else { "false" }
}

struct Native<'a> {
    model: Option<Select<'a>>,
    effort: Option<Select<'a>>,
    speed: Option<Select<'a>>,
    /// The permission-mode select.
    mode: Option<Select<'a>>,
    /// A separate plan switch (Codex), only when it offers `plan`.
    collaboration: Option<Select<'a>>,
    fast: Option<Toggle<'a>>,
}

impl<'a> Native<'a> {
    fn of(options: &'a [SessionConfigOptionInfo]) -> Self {
        Self {
            model: select_where(options, |o| {
                o.category.as_deref() == Some(MODEL_CATEGORY) || o.id == MODEL_CATEGORY
            }),
            effort: select_where(options, |o| o.category.as_deref() == Some(EFFORT_CATEGORY)),
            speed: select_where(options, |o| {
                o.category.as_deref() == Some(SPEED_CATEGORY)
                    && matches!(o.kind, SessionConfigKindInfo::Select(_))
                    && !is_on_off(o)
            }),
            mode: select_where(options, |o| o.category.as_deref() == Some(MODE_CATEGORY)),
            collaboration: select_where(options, |o| {
                o.id == COLLABORATION_ID || o.category.as_deref() == Some(COLLABORATION_ID)
            })
            .filter(|s| s.find(PLAN).is_some()),
            fast: fast_toggle(options),
        }
    }

    /// The model in effect, when the agent names one.
    fn current_model(&self) -> Option<&'a str> {
        self.model.as_ref().map(Select::current).filter(|m| !m.is_empty())
    }

    fn in_collaboration_plan(&self) -> bool {
        self.collaboration.as_ref().is_some_and(|c| c.current() == PLAN)
    }

    /// The native mode a session starts on, or returns to from plan or full
    /// access: the remembered one while the agent still offers it as a normal
    /// mode, else Codex's `workspace-write`, else the agent's first `standard`
    /// value, else its first value that is neither plan nor full access.
    fn start_value(&self, remembered: Option<&str>) -> Option<&'a str> {
        let mode = self.mode.as_ref()?;
        let normal = |v: &SessionConfigSelectOptionInfo| is_normal_kind(v.kind.as_deref());
        let standard = |v: &&SessionConfigSelectOptionInfo| v.kind.as_deref() == Some(STANDARD);
        remembered
            .and_then(|r| mode.find(r))
            .filter(|v| normal(v))
            .or_else(|| mode.find(CODEX_WORKSPACE_WRITE).filter(standard))
            .or_else(|| mode.values().find(standard))
            .or_else(|| mode.values().find(|v| normal(v)))
            .map(|v| v.value.as_str())
    }

    /// The native values of every option this module tracks.
    fn tracked_values(&self) -> BTreeMap<String, String> {
        [&self.model, &self.effort, &self.speed, &self.mode, &self.collaboration]
            .into_iter()
            .flatten()
            .map(|s| (s.id.to_string(), s.current().to_string()))
            .chain(self.fast.iter().map(|t| (t.id.to_string(), t.value(t.current).to_string())))
            .collect()
    }
}

fn is_normal_kind(kind: Option<&str>) -> bool {
    !matches!(kind, Some(PLAN) | Some(FULL_ACCESS))
}

/// Whether the session is in a plan mode the agent does not enforce: Codex's
/// plan switch only instructs the model, so file edits are still possible.
pub fn in_unenforced_plan(options: &[SessionConfigOptionInfo]) -> bool {
    Native::of(options).in_collaboration_plan()
}

/// The agent's config options, plus its ACP session modes as a
/// `category: "mode"` select (id [`ACP_MODE_ID`]) when no config option has
/// category `mode` and the agent lists any session modes: Gemini and other
/// agents that offer modes only through `session/set_mode`.
pub(crate) fn native_options(
    config: Option<&[SessionConfigOptionInfo]>,
    modes: Option<&SessionModeStateInfo>,
) -> Vec<SessionConfigOptionInfo> {
    let mut options = config.map(<[_]>::to_vec).unwrap_or_default();
    let has_mode = options.iter().any(|o| o.category.as_deref() == Some(MODE_CATEGORY));
    let Some(modes) = modes.filter(|m| !has_mode && !m.available_modes.is_empty()) else {
        return options;
    };
    options.push(SessionConfigOptionInfo {
        id: ACP_MODE_ID.to_string(),
        name: "Mode".to_string(),
        description: None,
        category: Some(MODE_CATEGORY.to_string()),
        kind: SessionConfigKindInfo::Select(SessionConfigSelectInfo {
            current_value: modes.current_mode_id.clone(),
            options: modes
                .available_modes
                .iter()
                .map(|m| SessionConfigSelectOptionInfo {
                    value: m.id.clone(),
                    name: m.name.clone(),
                    description: m.description.clone(),
                    kind: m.kind.clone(),
                })
                .collect(),
            groups: Vec::new(),
        }),
        recommended_value: None,
    });
    options
}

/// What a live session `s` offers: [`native_options`] of its state. Its
/// session modes count only once the handshake is done (`selectors_ready`):
/// agents send them before their config options, whose `mode` option wins.
pub(crate) fn native_of(s: &crate::acp::SessionState) -> Vec<SessionConfigOptionInfo> {
    native_options(s.config_options.as_deref(), s.modes.as_ref().filter(|_| s.selectors_ready))
}

/// Whether a live session with these fields has options to show.
pub(crate) fn has_options(
    config: Option<&[SessionConfigOptionInfo]>,
    modes: Option<&SessionModeStateInfo>,
    selectors_ready: bool,
) -> bool {
    config.is_some() || (modes.is_some() && selectors_ready)
}

/// Takes [`ACP_MODE_ID`] out of start or respawn values: it is the session
/// mode `spawn_agent` sets through `session/set_mode`, not a config option.
pub(crate) fn take_acp_mode(values: &mut BTreeMap<String, String>) -> Option<String> {
    values.remove(ACP_MODE_ID)
}

/// Set one native value: the ACP session mode through `session/set_mode`,
/// anything else through `session/set_config_option`.
async fn set_native(
    connections: &ConnectionManager,
    connection_id: &str,
    config_id: &str,
    value: &str,
) -> Result<(), crate::acp::error::AcpError> {
    if config_id == ACP_MODE_ID {
        connections.set_mode(connection_id, value.to_string()).await
    } else {
        connections
            .set_config_option(connection_id, config_id.to_string(), value.to_string())
            .await
    }
}

/// The agent's mode select's first value of `kind`, by native id.
pub fn mode_of_kind(options: &[SessionConfigOptionInfo], kind: &str) -> Option<String> {
    Native::of(options).mode?.by_kind(kind).map(|v| v.value.clone())
}

/// Whether the session plans: its current mode's kind is `plan`, or Codex's
/// plan switch is on.
pub fn is_planning(options: &[SessionConfigOptionInfo]) -> bool {
    let native = Native::of(options);
    native.in_collaboration_plan() || native.mode.as_ref().and_then(|m| m.current_kind()) == Some(PLAN)
}

/// The generic options for an agent's native config options.
pub fn project(options: &[SessionConfigOptionInfo]) -> SessionOptions {
    let native = Native::of(options);
    SessionOptions {
        model: native.model.as_ref().map(Select::choice),
        effort: native.effort.as_ref().map(Select::choice),
        speed: native.speed.as_ref().map(Select::choice),
        modes: native.mode.as_ref().and_then(Select::modes).map(|modes| ModesOption {
            ask_first: native.start_value(None).map(str::to_string),
            ..modes
        }),
        plan: native.collaboration.as_ref().map(|c| c.current() == PLAN),
        fast: native.fast.as_ref().map(|t| t.current),
        can_rewind_chat: None,
    }
}

// ─── Generic → native ────────────────────────────────────────────────────

pub fn option_unavailable(option: &str, value: &str) -> ZwiimError {
    ZwiimError::option_unavailable(option, value)
}

/// The native `(config_id, value)` sets that apply `request` to an agent whose
/// options are `options`, model first. Values the agent already holds are
/// skipped; a value or option the agent does not offer is `option_unavailable`.
pub fn resolve(
    options: &[SessionConfigOptionInfo],
    request: &OptionsRequest,
) -> Result<Vec<(String, String)>, ZwiimError> {
    let native = Native::of(options);
    let mut sets = Sets::default();
    for (name, select, value) in [
        ("model", &native.model, &request.model),
        ("effort", &native.effort, &request.effort),
        ("speed", &native.speed, &request.speed),
    ] {
        let Some(value) = value else { continue };
        match select {
            Some(s) if s.find(value).is_some() => sets.push(s, value),
            _ => return Err(option_unavailable(name, value)),
        }
    }
    // Off is what an agent without fast mode already runs.
    match (request.fast, &native.fast) {
        (Some(on), Some(fast)) => sets.toggle(fast, on),
        (Some(true), None) => return Err(option_unavailable("fast", encoded(true))),
        _ => {}
    }
    // The permission mode and Codex's plan switch are independent.
    if let Some(id) = &request.mode_id {
        match &native.mode {
            Some(m) if m.find(id).is_some() => sets.push(m, id),
            _ => return Err(option_unavailable("mode", id)),
        }
    }
    match (request.plan, &native.collaboration) {
        (Some(true), Some(c)) => sets.push(c, PLAN),
        (Some(false), _) => sets.leave_collaboration_plan(&native),
        (Some(true), None) => return Err(option_unavailable("plan", encoded(true))),
        (None, _) => {}
    }
    Ok(sets.0)
}

#[derive(Default)]
struct Sets(Vec<(String, String)>);

impl Sets {
    fn push(&mut self, select: &Select<'_>, value: &str) {
        if select.current() != value {
            self.0.push((select.id.to_string(), value.to_string()));
        }
    }

    fn toggle(&mut self, toggle: &Toggle<'_>, on: bool) {
        if toggle.current != on {
            self.0.push((toggle.id.to_string(), toggle.value(on).to_string()));
        }
    }

    fn leave_collaboration_plan(&mut self, native: &Native<'_>) {
        if let Some(c) = native.collaboration.as_ref().filter(|c| c.current() == PLAN) {
            if let Some(other) = c.values().find(|v| v.value != PLAN) {
                self.push(c, &other.value);
            }
        }
    }
}

/// `options` with each tracked option's current value replaced by the value
/// in `values` it still offers: what the agent will hold once those values
/// are replayed onto it.
fn overlay(
    mut options: Vec<SessionConfigOptionInfo>,
    values: &BTreeMap<String, String>,
) -> Vec<SessionConfigOptionInfo> {
    for option in &mut options {
        let Some(value) = values.get(&option.id) else {
            continue;
        };
        match &mut option.kind {
            SessionConfigKindInfo::Select(select) => {
                let offered = select
                    .options
                    .iter()
                    .chain(select.groups.iter().flat_map(|g| g.options.iter()))
                    .any(|v| &v.value == value);
                if offered {
                    select.current_value = value.clone();
                }
            }
            SessionConfigKindInfo::Boolean(b) => b.current_value = value == encoded(true),
        }
    }
    options
}

// ─── Persistence ─────────────────────────────────────────────────────────

/// A session's chosen native values.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Stored {
    values: BTreeMap<String, String>,
    /// The last normal (not plan, not full-access) permission mode, which
    /// `normal` returns to.
    normal_mode: Option<String>,
}

fn session_key(session_id: &str) -> String {
    format!("zwiim.session_options:{session_id}")
}

fn agent_key(agent: &str) -> String {
    format!("zwiim.agent_options:{agent}")
}

pub(crate) fn agent_name(agent_type: AgentType) -> Option<String> {
    serde_json::to_value(agent_type)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
}

async fn read_json<T: serde::de::DeserializeOwned>(
    db: &DatabaseConnection,
    key: &str,
) -> Option<T> {
    let raw = app_metadata_service::get_value(db, key).await.ok()??;
    serde_json::from_str(&raw).ok()
}

async fn write_json<T: Serialize>(db: &DatabaseConnection, key: &str, value: &T) {
    let Ok(raw) = serde_json::to_string(value) else {
        return;
    };
    if let Err(e) = app_metadata_service::upsert_value(db, key, &raw).await {
        tracing::warn!(key, error = %e, "[zwiim] failed to persist session options");
    }
}

async fn load(db: &DatabaseConnection, session_id: &str) -> Stored {
    read_json(db, &session_key(session_id)).await.unwrap_or_default()
}

/// The native values to replay when session `session_id`'s agent respawns.
pub async fn preferred_values(db: &DatabaseConnection, session_id: &str) -> BTreeMap<String, String> {
    load(db, session_id).await.values
}

/// The native options `agent` advertised most recently. A Grok catalog kept
/// before revision 71 still tags its synthesized effort `mode`; it is effort.
async fn agent_catalog(db: &DatabaseConnection, agent: &str) -> Option<Vec<SessionConfigOptionInfo>> {
    let mut catalog: Vec<SessionConfigOptionInfo> = read_json(db, &agent_key(agent)).await?;
    if agent == "grok" {
        for option in &mut catalog {
            if option.id == crate::acp::connection::GROK_EFFORT_OPTION_ID
                && option.category.as_deref() == Some(MODE_CATEGORY)
            {
                option.category = Some(EFFORT_CATEGORY.to_string());
            }
        }
    }
    Some(catalog)
}

fn model_effort_key(agent: &str) -> String {
    format!("zwiim.agent_model_effort:{agent}")
}

/// Effort belongs to the model, not the agent — Claude offers none on Haiku
/// and its own levels on each other model. Per model value: the native effort
/// option the agent reported while that model was current, `None` when it
/// offered none. A model not listed has not run on this host yet.
type ModelEfforts = BTreeMap<String, Option<SessionConfigOptionInfo>>;

async fn model_efforts(db: &DatabaseConnection, agent: &str) -> ModelEfforts {
    read_json(db, &model_effort_key(agent)).await.unwrap_or_default()
}

/// Set once fast mode learned as a speed has moved to fast mode.
const FAST_FROM_SPEED_KEY: &str = "zwiim.agent_model_fast_from_speed";

/// claude-agent-acp sends fast mode as an `off` / `on` select tagged `speed`
/// (Zwiim advertises no boolean options), which per-model speeds saved as a
/// speed before it was read as the Fast switch, leaving fast mode off on every
/// model. Once, at Host start, each such entry moves to fast mode.
pub async fn move_fast_learned_as_speed(db: &DatabaseConnection) {
    if app_metadata_service::get_value(db, FAST_FROM_SPEED_KEY).await.ok().flatten().is_some() {
        return;
    }
    for agent in crate::models::agent::BUILTIN_AGENT_TYPES.iter().filter_map(|a| agent_name(*a)) {
        let mut speeds = model_speeds(db, &agent).await;
        let moved: Vec<String> = speeds
            .iter()
            .filter(|(_, option)| option.as_ref().is_some_and(is_on_off))
            .map(|(model, _)| model.clone())
            .collect();
        if moved.is_empty() {
            continue;
        }
        let mut fast = fast_by_model(db, &agent).await;
        for model in moved {
            speeds.insert(model.clone(), None);
            fast.insert(model, true);
        }
        write_json(db, &model_speed_key(&agent), &speeds).await;
        write_json(db, &model_fast_key(&agent), &fast).await;
    }
    if let Err(e) = app_metadata_service::upsert_value(db, FAST_FROM_SPEED_KEY, "true").await {
        tracing::warn!(error = %e, "[zwiim] could not record fast mode's move from speed");
    }
}

/// Set once Grok's mistagged model efforts are forgotten.
const GROK_EFFORTS_CLEANED_KEY: &str = "zwiim.agent_model_effort_cleaned:grok";

/// Before revision 71 Grok's synthesized effort was tagged `mode`, so every
/// Grok model that ran was saved as offering no effort. Forget those once, at
/// Host start, so each is learned again; entries saved since are kept.
pub async fn forget_mistagged_grok_efforts(db: &DatabaseConnection) {
    if app_metadata_service::get_value(db, GROK_EFFORTS_CLEANED_KEY).await.ok().flatten().is_some() {
        return;
    }
    let mut efforts = model_efforts(db, "grok").await;
    efforts.retain(|_, effort| effort.is_some());
    write_json(db, &model_effort_key("grok"), &efforts).await;
    if let Err(e) = app_metadata_service::upsert_value(db, GROK_EFFORTS_CLEANED_KEY, "true").await {
        tracing::warn!(error = %e, "[zwiim] could not record Grok's efforts as cleaned");
    }
}

/// The effort a new session of `agent` can choose on each model that has run
/// here (`None`: that model offers no effort).
pub async fn effort_by_model(db: &DatabaseConnection, agent: &str) -> BTreeMap<String, Option<ChoiceOption>> {
    choices(model_efforts(db, agent).await)
}

/// `kept` once a session reports `reported`: the effort it reports now is
/// what its current model offers.
fn learn_model_effort(mut kept: ModelEfforts, reported: &[SessionConfigOptionInfo]) -> ModelEfforts {
    let native = Native::of(reported);
    let Some(model) = native.current_model() else {
        return kept;
    };
    let effort = native
        .effort
        .as_ref()
        .and_then(|e| reported.iter().find(|o| o.id == e.id))
        .cloned();
    kept.insert(model.to_string(), effort);
    kept
}

fn model_speed_key(agent: &str) -> String {
    format!("zwiim.agent_model_speed:{agent}")
}

/// Speed belongs to the model too (codex-acp lists the speeds the current
/// model supports): per model value, the native speed option it reported,
/// `None` when it offered none. A model not listed has not run here yet.
async fn model_speeds(db: &DatabaseConnection, agent: &str) -> ModelEfforts {
    read_json(db, &model_speed_key(agent)).await.unwrap_or_default()
}

/// The speeds a new session of `agent` can choose on each model that has run
/// here (`None`: that model offers no speed).
pub async fn speed_by_model(db: &DatabaseConnection, agent: &str) -> BTreeMap<String, Option<ChoiceOption>> {
    let mut speeds = choices(model_speeds(db, agent).await);
    for speed in speeds.values_mut().flatten() {
        at_start_speed(agent, speed);
    }
    speeds
}

/// `speed` at the one a new session of `agent` starts at: its own config's
/// where the model offers it, else the first (the agent's default).
fn at_start_speed(agent: &str, speed: &mut ChoiceOption) {
    let configured = configured_speed(agent).filter(|c| speed.values.iter().any(|v| &v.value == c));
    if let Some(start) = configured.or_else(|| speed.values.first().map(|v| v.value.clone())) {
        speed.current = start;
    }
}

/// The speed a new session of `agent` on `model` starts at by the agent's own
/// config, where Zwiim knows it and the model offers it; applied on start like
/// a default, so the speed shown is the speed run.
pub async fn predicted_speed(db: &DatabaseConnection, agent: &str, model: &str) -> Option<String> {
    let start = configured_speed(agent)?;
    let speed = known_speed(db, agent, model).await?;
    select_where(std::slice::from_ref(&speed), |_| true)?.find(&start).map(|_| start)
}

/// `kept` once a session reports `reported`: the speed it reports now is
/// what its current model offers.
fn learn_model_speed(mut kept: ModelEfforts, reported: &[SessionConfigOptionInfo]) -> ModelEfforts {
    let native = Native::of(reported);
    let Some(model) = native.current_model() else {
        return kept;
    };
    let speed = native
        .speed
        .as_ref()
        .and_then(|s| reported.iter().find(|o| o.id == s.id))
        .cloned();
    kept.insert(model.to_string(), speed);
    kept
}

/// `catalog` with its speed replaced by the one a model offers, or without
/// one when the model offers none.
fn with_model_speed(
    mut catalog: Vec<SessionConfigOptionInfo>,
    speed: Option<SessionConfigOptionInfo>,
) -> Vec<SessionConfigOptionInfo> {
    // Only the speed select: a switch tagged `speed` is the fast switch.
    catalog.retain(|o| o.category.as_deref() != Some(SPEED_CATEGORY) || as_toggle(o).is_some());
    catalog.extend(speed);
    catalog
}

/// The speed option `model` offers, once it has run here; `None` while it is
/// unknown too: the catalog's speed select is the last model's, and offering
/// it for another model would be a choice that does nothing.
async fn known_speed(db: &DatabaseConnection, agent: &str, model: &str) -> Option<SessionConfigOptionInfo> {
    model_speeds(db, agent).await.remove(model).flatten()
}

fn speed_relearn_key(agent: &str) -> String {
    format!("zwiim.agent_speed_relearn_asked:{agent}")
}

/// Whether `agent`'s options should be learned again so its models' speeds
/// are known: its catalog has a speed select but no model's speeds were kept
/// (a catalog saved before they were). True once per agent.
pub async fn needs_speed_relearn(db: &DatabaseConnection, agent: &str) -> bool {
    let Some(catalog) = agent_catalog(db, agent).await else {
        return false;
    };
    if Native::of(&catalog).speed.is_none() || !model_speeds(db, agent).await.is_empty() {
        return false;
    }
    if app_metadata_service::get_value(db, &speed_relearn_key(agent)).await.ok().flatten().is_some() {
        return false;
    }
    if let Err(e) = app_metadata_service::upsert_value(db, &speed_relearn_key(agent), "true").await {
        tracing::warn!(agent, error = %e, "[zwiim] could not record the speed relearn");
    }
    true
}

fn fast_relearn_key(agent: &str) -> String {
    format!("zwiim.agent_fast_relearn_asked:{agent}")
}

/// Whether `agent`'s options should be learned again so its catalog has fast
/// mode: a model is known to offer it but the catalog, saved before a model's
/// fast mode was kept in it, has none. True once per agent.
pub async fn needs_fast_relearn(db: &DatabaseConnection, agent: &str) -> bool {
    let Some(catalog) = agent_catalog(db, agent).await else {
        return false;
    };
    if fast_toggle(&catalog).is_some() || !fast_by_model(db, agent).await.values().any(|on| *on) {
        return false;
    }
    if app_metadata_service::get_value(db, &fast_relearn_key(agent)).await.ok().flatten().is_some() {
        return false;
    }
    if let Err(e) = app_metadata_service::upsert_value(db, &fast_relearn_key(agent), "true").await {
        tracing::warn!(agent, error = %e, "[zwiim] could not record the fast mode relearn");
    }
    true
}

/// Each model's kept option, as the choice a client shows.
fn choices(kept: ModelEfforts) -> BTreeMap<String, Option<ChoiceOption>> {
    kept.into_iter()
        .map(|(model, option)| {
            let choice = option
                .as_ref()
                .and_then(|o| select_where(std::slice::from_ref(o), |_| true))
                .map(|s| s.choice());
            (model, choice)
        })
        .collect()
}

fn model_fast_key(agent: &str) -> String {
    format!("zwiim.agent_model_fast:{agent}")
}

/// Fast mode belongs to the model too: per model value, whether it offers
/// fast mode. A model not listed has not run on this host yet.
pub async fn fast_by_model(db: &DatabaseConnection, agent: &str) -> BTreeMap<String, bool> {
    read_json(db, &model_fast_key(agent)).await.unwrap_or_default()
}

/// `kept` once a session reports `reported`: whether its current model offers
/// fast mode.
fn learn_model_fast(mut kept: BTreeMap<String, bool>, reported: &[SessionConfigOptionInfo]) -> BTreeMap<String, bool> {
    let native = Native::of(reported);
    if let Some(model) = native.current_model() {
        kept.insert(model.to_string(), native.fast.is_some());
    }
    kept
}

/// Keep what the current model of a session reporting `reported` offers.
async fn remember_model_report(db: &DatabaseConnection, agent: &str, reported: &[SessionConfigOptionInfo]) {
    let efforts = learn_model_effort(model_efforts(db, agent).await, reported);
    write_json(db, &model_effort_key(agent), &efforts).await;
    let speeds = learn_model_speed(model_speeds(db, agent).await, reported);
    write_json(db, &model_speed_key(agent), &speeds).await;
    let fast = learn_model_fast(fast_by_model(db, agent).await, reported);
    write_json(db, &model_fast_key(agent), &fast).await;
    keep_fast_option(db, agent, reported).await;
}

/// The agent's catalog with fast mode, off, once any model reports it. The
/// catalog is the report of the model a session started on, and the learning
/// run reports its other models one by one: without this, an agent first seen
/// on a model without fast mode never offers it to a chat that is not running,
/// whichever model that chat is on.
async fn keep_fast_option(db: &DatabaseConnection, agent: &str, reported: &[SessionConfigOptionInfo]) {
    let Some((id, off)) = fast_toggle(reported).map(|t| (t.id.to_string(), t.value(false))) else {
        return;
    };
    let Some(mut catalog) = agent_catalog(db, agent).await else {
        return;
    };
    if catalog.iter().any(|o| o.id == id) {
        return;
    }
    let Some(mut option) = reported.iter().find(|o| o.id == id).cloned() else {
        return;
    };
    match &mut option.kind {
        SessionConfigKindInfo::Select(select) => select.current_value = off.to_string(),
        SessionConfigKindInfo::Boolean(b) => b.current_value = false,
    }
    catalog.push(option);
    write_json(db, &agent_key(agent), &catalog).await;
}

/// `catalog` without fast mode when `model` is known not to offer it. The
/// catalog keeps the option once any model has reported it.
async fn with_model_fast(
    db: &DatabaseConnection,
    agent: &str,
    mut catalog: Vec<SessionConfigOptionInfo>,
    model: &str,
) -> Vec<SessionConfigOptionInfo> {
    if fast_by_model(db, agent).await.get(model) == Some(&false) {
        if let Some(id) = fast_toggle(&catalog).map(|t| t.id.to_string()) {
            catalog.retain(|o| o.id != id);
        }
    }
    catalog
}

/// `catalog` with its effort replaced by the one a model offers, or without
/// one when the model offers none.
fn with_model_effort(
    mut catalog: Vec<SessionConfigOptionInfo>,
    effort: Option<SessionConfigOptionInfo>,
) -> Vec<SessionConfigOptionInfo> {
    catalog.retain(|o| o.category.as_deref() != Some(EFFORT_CATEGORY));
    catalog.extend(effort);
    catalog
}

/// Keep what a session of `agent` reported: the agent's catalog and what its
/// current model offers.
pub(crate) async fn remember_agent_report(db: &DatabaseConnection, agent: &str, reported: &[SessionConfigOptionInfo]) {
    let kept = agent_catalog(db, agent).await;
    let first = kept.is_none();
    let catalog = merge_catalog(kept, reported);
    write_json(db, &agent_key(agent), &catalog).await;
    remember_model_report(db, agent, reported).await;
    // An agent's first catalog lets an old Host-wide default mode move to it.
    if first {
        crate::settings::migrate_default_mode(db).await;
    }
}

/// The options a new session of `agent` can choose, from what the agent last
/// advertised on this host; `None` before its first session. A new session
/// starts on the agent's start mode, out of plan, with fast mode off, whatever
/// the last one used. An agent that picks its start mode from its own config
/// before launch (codex-acp's `INITIAL_AGENT_MODE`) shows that one, full
/// access included.
pub async fn for_new_session(db: &DatabaseConnection, agent: &str) -> Option<SessionOptions> {
    let catalog = agent_catalog(db, agent).await?;
    let catalog = match Native::of(&catalog).current_model().map(str::to_string) {
        Some(model) => {
            let catalog = with_model_fast(db, agent, catalog, &model).await;
            with_model_speed(catalog, known_speed(db, agent, &model).await)
        }
        None => catalog,
    };
    let mut options = project(&idle_options(catalog, &Stored::default()));
    options.fast = options.fast.map(|_| false);
    if let Some(speed) = options.speed.as_mut() {
        at_start_speed(agent, speed);
    }
    if let (Some(modes), Some(start)) = (options.modes.as_mut(), configured_start(agent)) {
        if modes.values.iter().any(|v| v.value == start) {
            modes.current = start;
        }
    }
    Some(options)
}

/// The mode a new session of `agent` starts in by the agent's own config,
/// where Zwiim knows it and the agent still lists it; `None` when it starts
/// where `for_new_session` would show without it. Applied on start like a
/// default, so the mode shown is the mode run.
pub async fn predicted_start(db: &DatabaseConnection, agent: &str) -> Option<String> {
    let start = configured_start(agent)?;
    let modes = project(&agent_catalog(db, agent).await?).modes?;
    modes.values.iter().any(|v| v.value == start).then_some(start)
}

/// The start mode `agent`'s own config gives it before launch: codex-acp's
/// `INITIAL_AGENT_MODE`, mapped from `~/.codex/config.toml` exactly as the
/// launcher does.
#[cfg(not(test))]
fn configured_start(agent: &str) -> Option<String> {
    match agent {
        "codex" => crate::commands::acp::codex_launch_initial_agent_mode(),
        _ => None,
    }
}

/// The speed `agent`'s own config starts it at before launch: codex-acp's
/// `service_tier` in `~/.codex/config.toml`, mapped as codex-acp maps it.
#[cfg(not(test))]
fn configured_speed(agent: &str) -> Option<String> {
    match agent {
        "codex" => crate::commands::acp::codex_launch_speed(),
        _ => None,
    }
}

#[cfg(test)]
thread_local! {
    static CONFIGURED_START: std::cell::RefCell<Option<(String, String)>> = const { std::cell::RefCell::new(None) };
    static CONFIGURED_SPEED: std::cell::RefCell<Option<(String, String)>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn configured_speed(agent: &str) -> Option<String> {
    CONFIGURED_SPEED.with(|c| c.borrow().as_ref().filter(|(a, _)| a == agent).map(|(_, s)| s.clone()))
}

/// Until dropped, `agent`'s config starts it at `speed` on this thread.
#[cfg(test)]
pub(crate) fn configured_speed_for_test(agent: &str, speed: &str) -> impl Drop {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            CONFIGURED_SPEED.with(|c| *c.borrow_mut() = None);
        }
    }
    CONFIGURED_SPEED.with(|c| *c.borrow_mut() = Some((agent.to_string(), speed.to_string())));
    Reset
}

/// Tests never read the developer's own agent configs.
#[cfg(test)]
fn configured_start(agent: &str) -> Option<String> {
    CONFIGURED_START.with(|c| c.borrow().as_ref().filter(|(a, _)| a == agent).map(|(_, m)| m.clone()))
}

/// Until dropped, `agent`'s config starts it in `mode` on this thread.
#[cfg(test)]
pub(crate) fn configured_start_for_test(agent: &str, mode: &str) -> impl Drop {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            CONFIGURED_START.with(|c| *c.borrow_mut() = None);
        }
    }
    CONFIGURED_START.with(|c| *c.borrow_mut() = Some((agent.to_string(), mode.to_string())));
    Reset
}

/// How long after trying to learn an agent's options it is tried again.
const LEARN_RETRY: Duration = Duration::from_secs(300);

/// When each agent's options were last tried, so repeated `agent.list` calls
/// do not open a session each.
static LEARN_TRIED: std::sync::LazyLock<std::sync::Mutex<BTreeMap<AgentType, std::time::Instant>>> =
    std::sync::LazyLock::new(Default::default);

/// How long a throwaway session may take to advertise its options, and to
/// switch to another model.
const LEARN_WAIT: Duration = Duration::from_secs(60);
const SWITCH_WAIT: Duration = Duration::from_secs(5);
/// Lets updates the agent sends right after another land before reading.
const LEARN_GRACE: Duration = Duration::from_millis(500);

/// Learn what a new session of `agent_type` can choose before its first
/// session here, in the background: open a throwaway session in an empty
/// directory, keep the options and slash commands it advertises, switch it
/// through each model to learn the effort and fast mode each offers, and
/// close it. Nothing
/// is prompted. The next `agent.list` reports them.
pub fn learn_in_background(state: Arc<AppState>, agent_type: AgentType) {
    let Some(agent) = agent_name(agent_type) else {
        return;
    };
    {
        let mut tried = LEARN_TRIED.lock().unwrap_or_else(|e| e.into_inner());
        if tried.get(&agent_type).is_some_and(|at| at.elapsed() < LEARN_RETRY) {
            return;
        }
        tried.insert(agent_type, std::time::Instant::now());
    }
    tokio::spawn(async move {
        let dir = state.data_dir.join("probe");
        if let Err(e) = std::fs::create_dir_all(&dir) {
            tracing::warn!(agent, error = %e, "[zwiim] no directory to learn agent options in");
            return;
        }
        if let Err(e) = learn(&state, agent_type, &agent, dir.to_string_lossy().into_owned()).await {
            tracing::warn!(agent, error = %e, "[zwiim] could not learn agent options");
        }
    });
}

async fn learn(
    state: &AppState,
    agent_type: AgentType,
    agent: &str,
    dir: String,
) -> Result<(), crate::acp::error::AcpError> {
    use crate::acp::error::AcpError;
    crate::commands::acp::verify_agent_installed(agent_type).await?;
    let env =
        crate::commands::acp::build_session_runtime_env(&state.db, agent_type, None, &state.data_dir).await?;
    let manager = &state.connection_manager;
    let conn_id = manager
        .spawn_agent(
            agent_type,
            Some(dir),
            None,
            env,
            "zwiim-options".to_string(),
            crate::web::event_bridge::EventEmitter::Noop,
            None,
            BTreeMap::new(),
        )
        .await?;
    let learned = match manager.get_state(&conn_id).await {
        Some(session) => learn_from(state, &conn_id, &session, agent).await,
        None => Err(AcpError::ConnectionNotFound(conn_id.clone())),
    };
    let _ = manager.disconnect(&conn_id).await;
    learned
}

async fn learn_from(
    state: &AppState,
    conn_id: &str,
    session: &tokio::sync::RwLock<crate::acp::SessionState>,
    agent: &str,
) -> Result<(), crate::acp::error::AcpError> {
    let db = &state.db.conn;
    wait_until(session, LEARN_WAIT, |s| s.selectors_ready.then_some(()))
        .await
        .ok_or(crate::acp::error::AcpError::ProbeTimedOut)?;
    tokio::time::sleep(LEARN_GRACE).await;
    let (reported, commands) = {
        let s = session.read().await;
        (native_of(&s), s.available_commands.clone())
    };
    if !commands.is_empty() {
        crate::session_commands::remember(db, agent, &commands).await;
    }
    if reported.is_empty() {
        return Ok(());
    }
    remember_agent_report(db, agent, &reported).await;
    // Effort and fast mode belong to the model: switch to each other model to
    // learn its own.
    let Some(model) = Native::of(&reported).model else {
        return Ok(());
    };
    let (model_id, current) = (model.id.to_string(), model.current().to_string());
    let others: Vec<String> = model
        .values()
        .map(|v| v.value.clone())
        .filter(|v| *v != current)
        .collect();
    for value in others {
        state
            .connection_manager
            .set_config_option(conn_id, model_id.clone(), value.clone())
            .await?;
        let switched = wait_until(session, SWITCH_WAIT, |s| {
            let options = s.config_options.as_deref()?;
            let now = Native::of(options).model?.current() == value;
            now.then_some(())
        })
        .await;
        if switched.is_none() {
            continue;
        }
        tokio::time::sleep(LEARN_GRACE).await;
        let now = native_of(&*session.read().await);
        remember_model_report(db, agent, &now).await;
    }
    Ok(())
}

/// Poll `session` until `ready` answers, or `None` after `timeout`.
async fn wait_until<T>(
    session: &tokio::sync::RwLock<crate::acp::SessionState>,
    timeout: Duration,
    ready: impl Fn(&crate::acp::SessionState) -> Option<T>,
) -> Option<T> {
    let start = std::time::Instant::now();
    loop {
        if let Some(value) = ready(&*session.read().await) {
            return Some(value);
        }
        if start.elapsed() >= timeout {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

// ─── Session operations ──────────────────────────────────────────────────

/// Session `row`'s options: live from its agent when one is attached, else
/// what the agent will hold once respawned. `None` when neither is known.
pub async fn read(
    db: &DatabaseConnection,
    connections: &ConnectionManager,
    row: &conversation::Model,
    session_id: &str,
) -> Option<SessionOptions> {
    let options = match live_options(connections, row).await {
        Some(live) => project(&live),
        None => {
            let stored = load(db, session_id).await;
            project(&idle_view(db, &row.agent_type, &stored, None).await?)
        }
    };
    Some(SessionOptions {
        can_rewind_chat: Some(rewinds_chat(db, row).await),
        ..options
    })
}

/// Whether session `row` can have its chat rewound: its agent can, and it is
/// not in a root workspace, where a rewind is refused (`root_workspace`).
async fn rewinds_chat(db: &DatabaseConnection, row: &conversation::Model) -> bool {
    agent_rewinds_chat(&row.agent_type)
        && <crate::db::entities::folder::Entity as sea_orm::EntityTrait>::find_by_id(row.folder_id)
            .one(db)
            .await
            .ok()
            .flatten()
            .is_some_and(|folder| folder.parent_id.is_some())
}

/// Whether an agent of wire type `agent_type` can have a chat rewound.
fn agent_rewinds_chat(agent_type: &str) -> bool {
    crate::models::agent::AgentType::from_wire(agent_type).is_some_and(crate::session::can_rewind_chat)
}

/// `idle_options` for session `stored` of `agent`, with the effort and fast
/// mode of the model it will run (`model`, else its current one) once that
/// model has run here: a session moved to a model without effort shows none,
/// and never keeps another model's effort.
async fn idle_view(
    db: &DatabaseConnection,
    agent: &str,
    stored: &Stored,
    model: Option<&str>,
) -> Option<Vec<SessionConfigOptionInfo>> {
    let options = idle_options(agent_catalog(db, agent).await?, stored);
    let current = Native::of(&options).model.as_ref().map(|m| m.current().to_string());
    let Some(model) = model.map(str::to_string).or(current) else {
        return Some(options);
    };
    let options = with_model_fast(db, agent, options, &model).await;
    let options = match model_efforts(db, agent).await.remove(&model) {
        Some(effort) => with_model_effort(options, effort),
        None => options,
    };
    let options = at_default_speed(with_model_speed(options, known_speed(db, agent, &model).await));
    Some(overlay(options, &stored.values))
}

/// `options` with the speed at the agent's default, its first value: a new
/// chat never takes the last one's speed.
fn at_default_speed(mut options: Vec<SessionConfigOptionInfo>) -> Vec<SessionConfigOptionInfo> {
    for option in &mut options {
        if option.category.as_deref() != Some(SPEED_CATEGORY) || is_on_off(option) {
            continue;
        }
        if let SessionConfigKindInfo::Select(select) = &mut option.kind {
            if let Some(first) = select.options.iter().chain(select.groups.iter().flat_map(|g| g.options.iter())).next() {
                select.current_value = first.value.clone();
            }
        }
    }
    options
}

/// What session `stored`'s agent will hold once (re)spawned: the agent's last
/// advertised options with its permission mode back at normal — the catalog's
/// current values belong to whichever session advertised last, and a new agent
/// never starts in another session's plan or full-access mode — then the
/// session's own values replayed on top.
fn idle_options(mut catalog: Vec<SessionConfigOptionInfo>, stored: &Stored) -> Vec<SessionConfigOptionInfo> {
    let (mode_id, normal, collaboration) = {
        let native = Native::of(&catalog);
        (
            native.mode.as_ref().map(|m| m.id.to_string()),
            native.start_value(None).map(str::to_string),
            native
                .collaboration
                .as_ref()
                .filter(|c| c.current() == PLAN)
                .and_then(|c| c.values().find(|v| v.value != PLAN).map(|v| (c.id.to_string(), v.value.clone()))),
        )
    };
    for option in &mut catalog {
        let SessionConfigKindInfo::Select(select) = &mut option.kind else {
            continue;
        };
        if Some(&option.id) == mode_id.as_ref() {
            if let Some(normal) = &normal {
                select.current_value = normal.clone();
            }
        }
        if let Some((id, value)) = &collaboration {
            if &option.id == id {
                select.current_value = value.clone();
            }
        }
    }
    overlay(at_default_speed(catalog), &stored.values)
}

async fn live_options(
    connections: &ConnectionManager,
    row: &conversation::Model,
) -> Option<Vec<SessionConfigOptionInfo>> {
    let connection_id = crate::session::connection_for(connections, row).await?;
    let state = connections.get_state(&connection_id).await?;
    let s = state.read().await;
    has_options(s.config_options.as_deref(), s.modes.as_ref(), s.selectors_ready).then(|| native_of(&s))
}

/// Apply `request` to session `row` between turns. With an agent attached the
/// sets go to it now (and persist through the tracker once it confirms);
/// otherwise they are validated against what the agent last advertised and
/// persisted, to be applied when it respawns. Callers hold the session lock.
pub async fn change(
    db: &DatabaseConnection,
    connections: &ConnectionManager,
    row: &conversation::Model,
    session_id: &str,
    request: &OptionsRequest,
) -> Result<(), ZwiimError> {
    let stored = load(db, session_id).await;
    if let Some(connection_id) = crate::session::connection_for(connections, row).await {
        let state = connections
            .get_state(&connection_id)
            .await
            .ok_or_else(ZwiimError::session_not_live)?;
        // A starting agent has not advertised its options yet (and may be
        // about to run a queued first turn): wait for it before resolving.
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        let options = loop {
            {
                let s = state.read().await;
                match s.status {
                    ConnectionStatus::Prompting => return Err(ZwiimError::turn_in_progress()),
                    ConnectionStatus::Connecting if std::time::Instant::now() < deadline => {}
                    _ => break native_of(&s),
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        };
        return apply_live(connections, &connection_id, &state, &options, request).await;
    }
    // Effort is resolved against the requested model's own.
    let options = idle_view(db, &row.agent_type, &stored, request.model.as_deref())
        .await
        .ok_or_else(|| option_unavailable_any(request))?;
    let sets = resolve(&options, request)?;
    let mut next = stored;
    for (config_id, value) in sets {
        next.values.insert(config_id, value);
    }
    remember_normal(&mut next, &options);
    // A session keeps only an effort, speed and fast mode its model offers.
    // A speed dropped on a model without speeds is not kept for later: back
    // on a model with speeds, the session shows that model's default.
    let view = idle_view(db, &row.agent_type, &next, None).await.unwrap_or_default();
    if Native::of(&view).fast.is_none() {
        let catalog = agent_catalog(db, &row.agent_type).await.unwrap_or_default();
        if let Some(id) = fast_toggle(&catalog).map(|t| t.id.to_string()) {
            next.values.remove(&id);
        }
    }
    let speed = Native::of(&view).speed.map(|s| (s.id.to_string(), s));
    let catalog_speeds: Vec<String> = agent_catalog(db, &row.agent_type)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|o| o.category.as_deref() == Some(SPEED_CATEGORY) && as_toggle(o).is_none())
        .map(|o| o.id)
        .collect();
    for speed_id in &catalog_speeds {
        let kept = next.values.get(speed_id).is_some_and(|value| {
            speed.as_ref().is_some_and(|(id, s)| id == speed_id && s.find(value).is_some())
        });
        if !kept {
            next.values.remove(speed_id);
        }
    }
    let offered = Native::of(&view).effort.map(|e| (e.id.to_string(), e));
    let catalog = agent_catalog(db, &row.agent_type).await.unwrap_or_default();
    for effort_id in catalog.iter().filter(|o| o.category.as_deref() == Some(EFFORT_CATEGORY)).map(|o| &o.id) {
        let kept = next.values.get(effort_id).is_some_and(|value| {
            offered.as_ref().is_some_and(|(id, e)| id == effort_id && e.find(value).is_some())
        });
        if !kept {
            next.values.remove(effort_id);
        }
    }
    write_json(db, &session_key(session_id), &next).await;
    Ok(())
}

/// Wait (bounded) until the agent holds every value in `sets` or stops
/// answering, so the caller reads back what the agent actually settled on —
/// including a value it refused.
async fn settle(
    state: &tokio::sync::RwLock<crate::acp::SessionState>,
    sets: &[(String, String)],
) {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let mut errors_before = None;
    while std::time::Instant::now() < deadline {
        {
            let s = state.read().await;
            let errors = s.last_error.as_ref().map(|e| e.message.clone());
            let now = native_of(&s);
            let settled = sets.iter().all(|(id, value)| {
                now.iter()
                    .find(|o| &o.id == id)
                    .is_some_and(|o| match &o.kind {
                        SessionConfigKindInfo::Select(select) => &select.current_value == value,
                        SessionConfigKindInfo::Boolean(b) => encoded(b.current_value) == value,
                    })
            });
            if settled {
                return;
            }
            match &errors_before {
                None => errors_before = Some(errors),
                Some(before) if *before != errors => return,
                Some(_) => {}
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn option_unavailable_any(request: &OptionsRequest) -> ZwiimError {
    if let Some(model) = &request.model {
        option_unavailable("model", model)
    } else if let Some(effort) = &request.effort {
        option_unavailable("effort", effort)
    } else if let Some(speed) = &request.speed {
        option_unavailable("speed", speed)
    } else if let Some(id) = &request.mode_id {
        option_unavailable("mode", id)
    } else if let Some(on) = request.plan {
        option_unavailable("plan", encoded(on))
    } else {
        option_unavailable("fast", encoded(request.fast.unwrap_or_default()))
    }
}

/// Keep `stored.normal_mode` on the permission mode in `stored.values` while
/// that mode is a normal one.
fn remember_normal(stored: &mut Stored, options: &[SessionConfigOptionInfo]) {
    let options = overlay(options.to_vec(), &stored.values);
    let native = Native::of(&options);
    if let Some(m) = native.mode.as_ref() {
        if is_normal_kind(m.current_kind()) {
            stored.normal_mode = Some(m.current().to_string());
        }
    }
}

/// The native values that give a brand-new session of `agent` the options in
/// `request`, resolved against what the agent last advertised here, for
/// `spawn_agent` to apply before the session is first used (and re-assert if
/// the agent drifts off them). `None` when the agent has never advertised its
/// options on this host: the caller applies them after spawn instead.
pub async fn preferred_for_start(
    db: &DatabaseConnection,
    agent: AgentType,
    request: &OptionsRequest,
) -> Result<Option<BTreeMap<String, String>>, ZwiimError> {
    // A new Claude chat still has its mode to set (`ask_first_start`).
    if request.is_empty() && agent != AgentType::ClaudeCode {
        return Ok(Some(BTreeMap::new()));
    }
    let Some(name) = agent_name(agent) else {
        return Ok(None);
    };
    let Some(mut catalog) = agent_catalog(db, &name).await else {
        return Ok(None);
    };
    // Effort, speed and fast mode are checked against the requested model's
    // own, once it has run here.
    if let Some(model) = &request.model {
        if let Some(effort) = model_efforts(db, &name).await.remove(model) {
            catalog = with_model_effort(catalog, effort);
        }
        catalog = with_model_fast(db, &name, catalog, model).await;
    }
    // Speed only where the model it starts on is known to offer it.
    if let Some(model) = request.model.clone().or_else(|| Native::of(&catalog).current_model().map(str::to_string)) {
        catalog = with_model_speed(catalog, known_speed(db, &name, &model).await);
    }
    // A new session starts from the agent's defaults, not from what the last
    // one held: clear every current value so each requested one is applied.
    for option in &mut catalog {
        if let SessionConfigKindInfo::Select(select) = &mut option.kind {
            select.current_value.clear();
        }
    }
    let mut values: BTreeMap<String, String> = resolve(&catalog, request)?.into_iter().collect();
    // A boolean has no empty value to clear: send a requested one either way.
    if let (Some(on), Some(fast)) = (request.fast, Native::of(&catalog).fast) {
        values.insert(fast.id.to_string(), fast.value(on).to_string());
    }
    // A Claude chat asked for no mode is set from the mode it really starts
    // in (`ask_first_start`), which only the live agent knows: the cached
    // catalog holds the last chat's. Checked here, applied after spawn.
    if agent == AgentType::ClaudeCode && request.mode_id.is_none() {
        return Ok(None);
    }
    Ok(Some(values))
}

/// claude-agent-acp 0.101.0 starts a session in `auto`, where Claude decides
/// what to ask. Zwiim counts that as Normal too, so a new chat would quietly
/// stop asking before it edits. A new Claude chat asked for no mode starts on
/// the agent's first ask-first (`standard`) value, Manual, as before 0.101.0.
fn ask_first_start(
    agent: AgentType,
    options: &[SessionConfigOptionInfo],
    request: &OptionsRequest,
) -> Option<(String, String)> {
    if agent != AgentType::ClaudeCode || request.mode_id.is_some() {
        return None;
    }
    let native = Native::of(options);
    let mode = native.mode.as_ref()?;
    if mode.current_kind() == Some(STANDARD) {
        return None;
    }
    let manual = mode.by_kind(STANDARD)?;
    Some((mode.id.to_string(), manual.value.clone()))
}

/// Record the values a new session was started with, so it reads right
/// before its agent first reports. The tracker's first report replaces them;
/// an entry it already wrote is left alone.
pub async fn remember_start(db: &DatabaseConnection, session_id: &str, values: BTreeMap<String, String>) {
    if read_json::<Stored>(db, &session_key(session_id)).await.is_some() {
        return;
    }
    let stored = Stored {
        values,
        normal_mode: None,
    };
    write_json(db, &session_key(session_id), &stored).await;
}

/// Replace what session `session_id` holds with the `values` it starts with,
/// for a session that moved to another agent before it ever ran.
pub async fn restart_with(db: &DatabaseConnection, session_id: &str, values: BTreeMap<String, String>) {
    let stored = Stored {
        values,
        normal_mode: None,
    };
    write_json(db, &session_key(session_id), &stored).await;
}

/// Wait (bounded) for a freshly spawned agent to advertise its options, then
/// resolve `request` against them and apply them ahead of the first prompt.
pub async fn apply_on_start(
    connections: &ConnectionManager,
    connection_id: &str,
    request: &OptionsRequest,
) -> Result<(), ZwiimError> {
    let state = connections
        .get_state(connection_id)
        .await
        .ok_or_else(ZwiimError::session_not_live)?;
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    let options = loop {
        {
            let s = state.read().await;
            if s.selectors_ready {
                break native_of(&s);
            }
            if matches!(
                s.status,
                ConnectionStatus::Disconnected | ConnectionStatus::Error
            ) {
                return Err(ZwiimError::session_not_live());
            }
        }
        if std::time::Instant::now() >= deadline {
            // Nothing was asked for: the chat starts as the agent starts it.
            if request.is_empty() {
                return Ok(());
            }
            return Err(option_unavailable_any(request));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    // Settles before the first prompt, so it runs with the options in effect.
    apply_live(connections, connection_id, &state, &options, request).await?;
    let agent = state.read().await.agent_type;
    let now = native_of(&*state.read().await);
    // Manual is Zwiim's choice, not the request's: a chat the agent won't
    // move off `auto` still starts, as it would have before.
    if let Some(set) = ask_first_start(agent, &now, request) {
        if let Err(e) = set_all(connections, connection_id, &state, &[set]).await {
            tracing::warn!("[session-options] could not start the chat in Manual: {e:?}");
        }
    }
    Ok(())
}

/// Resolve `request` against `options`, the live agent's, and apply it,
/// waiting for the agent to settle. Fast mode belongs to the model, so it is
/// resolved once the rest of `request` has left its model in effect.
async fn apply_live(
    connections: &ConnectionManager,
    connection_id: &str,
    state: &tokio::sync::RwLock<crate::acp::SessionState>,
    options: &[SessionConfigOptionInfo],
    request: &OptionsRequest,
) -> Result<(), ZwiimError> {
    let rest = OptionsRequest {
        fast: None,
        speed: None,
        ..request.clone()
    };
    set_all(connections, connection_id, state, &resolve(options, &rest)?).await?;
    if request.fast.is_none() && request.speed.is_none() {
        return Ok(());
    }
    // Speed and fast mode belong to the model: resolved on the one now in effect.
    let now = native_of(&*state.read().await);
    let model_owned = OptionsRequest {
        fast: request.fast,
        speed: request.speed.clone(),
        ..Default::default()
    };
    set_all(connections, connection_id, state, &resolve(&now, &model_owned)?).await
}

async fn set_all(
    connections: &ConnectionManager,
    connection_id: &str,
    state: &tokio::sync::RwLock<crate::acp::SessionState>,
    sets: &[(String, String)],
) -> Result<(), ZwiimError> {
    for (config_id, value) in sets {
        set_native(connections, connection_id, config_id, value).await?;
    }
    settle(state, sets).await;
    Ok(())
}

/// The native mode an agent enters when the user answers its plan-approval
/// (`switch_mode`) request with `option_id`, for agents that switch without
/// reporting it. Claude (claude-agent-acp ≤ 0.81.0) applies the mode chosen on
/// ExitPlanMode inside the SDK but leaves its advertised mode on `plan`.
fn mode_after_plan_exit(agent: AgentType, option_id: &str) -> Option<&'static str> {
    match (agent, option_id) {
        (AgentType::ClaudeCode, CLAUDE_EXIT_PLAN_DEFAULT) => Some("default"),
        (AgentType::ClaudeCode, "exit-plan-accept-edits") => Some("acceptEdits"),
        (AgentType::ClaudeCode, "exit-plan-auto") => Some("auto"),
        (AgentType::ClaudeCode, "exit-plan-bypass") => Some("bypassPermissions"),
        _ => None,
    }
}

/// After the user answered a plan-approval request with `option_id`, bring
/// the agent's advertised mode in line with the mode it actually switched to,
/// so clients (and a later Plan request) see the truth. Advisory: a failure
/// leaves the agent running, only its reported mode stale.
pub async fn sync_plan_exit(
    connections: &ConnectionManager,
    connection_id: &str,
    agent: AgentType,
    option_id: &str,
) {
    let Some(target) = mode_after_plan_exit(agent, option_id) else {
        return;
    };
    set_mode(connections, connection_id, |_| Some(target.to_string())).await;
}

/// After the user approved a plan from the Zwiim plan card, move the agent to
/// unattended (Auto) where it offers it, else to session `session_id`'s
/// remembered normal mode, so the approved plan is implemented without
/// further prompts. Advisory, like `sync_plan_exit`.
pub async fn sync_plan_approve(
    db: &DatabaseConnection,
    connections: &ConnectionManager,
    connection_id: &str,
    session_id: &str,
) {
    let remembered = load(db, session_id).await.normal_mode;
    set_mode(connections, connection_id, |native| {
        native
            .mode
            .as_ref()?
            .by_kind(FULL_ACCESS)
            .map(|v| v.value.as_str())
            .or_else(|| native.start_value(remembered.as_deref()))
            .map(str::to_string)
    })
    .await;
}

/// Set the agent's permission mode to `target(native)` when it offers that
/// value and is not already on it.
async fn set_mode(
    connections: &ConnectionManager,
    connection_id: &str,
    target: impl FnOnce(&Native<'_>) -> Option<String>,
) {
    let Some(state) = connections.get_state(connection_id).await else {
        return;
    };
    let (config_id, target) = {
        let s = state.read().await;
        let options = native_of(&s);
        let native = Native::of(&options);
        let Some(target) = target(&native) else {
            return;
        };
        match native.mode {
            Some(mode) if mode.current() != target && mode.find(&target).is_some() => {
                (mode.id.to_string(), target)
            }
            _ => return,
        }
    };
    if let Err(e) = set_native(connections, connection_id, &config_id, &target).await {
        tracing::warn!("[session_options] failed to sync mode after plan approval: {e}");
    }
}

// ─── Tracker ─────────────────────────────────────────────────────────────

/// Follow every agent's option changes — the client's, and the agent's own
/// (e.g. leaving plan mode on plan approval) — into the per-agent catalog and
/// the per-session preferences.
pub fn spawn_tracker(state: Arc<AppState>) {
    let mut rx = state.acp_event_bus.subscribe();
    tokio::spawn(async move {
        loop {
            let envelope = match rx.recv().await {
                Ok(envelope) => envelope,
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return,
            };
            if matches!(
                envelope.payload,
                AcpEvent::SessionConfigOptions { .. }
                    | AcpEvent::SessionModes { .. }
                    | AcpEvent::ModeChanged { .. }
                    | AcpEvent::SelectorsReady
                    | AcpEvent::ConversationLinked { .. }
            ) {
                track(&state, &envelope.connection_id).await;
            }
        }
    });
}

async fn track(state: &AppState, connection_id: &str) {
    let Some(session_state) = state.connection_manager.get_state(connection_id).await else {
        return;
    };
    let (agent_type, conversation_id, options) = {
        let s = session_state.read().await;
        (s.agent_type, s.conversation_id, native_of(&s))
    };
    if options.is_empty() {
        return;
    }
    let db = &state.db.conn;
    if let Some(agent) = agent_name(agent_type) {
        remember_agent_report(db, &agent, &options).await;
    }
    let Some(conversation_id) = conversation_id else {
        return;
    };
    let Ok(Some(row)) = <conversation::Entity as sea_orm::EntityTrait>::find_by_id(conversation_id)
        .one(db)
        .await
    else {
        return;
    };
    let Some(session_id) = row.session_id else {
        return;
    };
    let mut stored = load(db, &session_id).await;
    stored.values = Native::of(&options).tracked_values();
    remember_normal(&mut stored, &options);
    write_json(db, &session_key(&session_id), &stored).await;
}

/// The agent's catalog once a session reports `reported`: each reported option
/// replaces the one kept, and a kept option the report lacks stays. Some
/// options belong to the session's model, not the agent — Claude offers no
/// effort on Haiku — so one session on such a model must not take them from
/// every new session.
fn merge_catalog(
    kept: Option<Vec<SessionConfigOptionInfo>>,
    reported: &[SessionConfigOptionInfo],
) -> Vec<SessionConfigOptionInfo> {
    let mut catalog = reported.to_vec();
    catalog.extend(
        kept.into_iter()
            .flatten()
            .filter(|k| !reported.iter().any(|r| r.id == k.id)),
    );
    // A session-mode select kept from before the agent's real `mode` option.
    let real_mode = catalog
        .iter()
        .any(|o| o.id != ACP_MODE_ID && o.category.as_deref() == Some(MODE_CATEGORY));
    if real_mode {
        catalog.retain(|o| o.id != ACP_MODE_ID);
    }
    catalog
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::acp::types::{SessionConfigBooleanInfo, SessionModeInfo, SessionModeStateInfo};

    #[test]
    fn projects_the_agents_own_modes() {
        let modes = project(&claude("acceptEdits")).modes.unwrap();
        assert_eq!(modes.current, "acceptEdits");
        let ids: Vec<_> = modes.values.iter().map(|v| v.value.as_str()).collect();
        assert_eq!(ids, ["default", "acceptEdits", "plan", "auto", "bypassPermissions"]);
        assert_eq!(modes.values[0].label, "Manual");
        assert_eq!(modes.values[4].kind.as_deref(), Some("full_access"));
        assert_eq!(modes.values[3].kind.as_deref(), Some("auto_review"));
        let read_only = project(&codex("read-only", "plan"));
        assert_eq!(read_only.modes.unwrap().current, "read-only");
        assert_eq!(read_only.plan, Some(true));
        assert_eq!(project(&codex("agent", "default")).plan, Some(false));
        assert_eq!(project(&claude("default")).plan, None);
    }

    /// codex-acp 2.x lists its real read-only sandbox first: asking first
    /// means Workspace access there, Manual for Claude.
    #[test]
    fn names_the_mode_that_asks_first() {
        assert_eq!(project(&codex("agent-full-access", "default")).modes.unwrap().ask_first.as_deref(), Some("workspace-write"));
        assert_eq!(project(&claude("bypassPermissions")).modes.unwrap().ask_first.as_deref(), Some("default"));
        let untagged = native_options(None, Some(&gemini("yolo")));
        assert_eq!(project(&untagged).modes.unwrap().ask_first.as_deref(), Some("default"));
        let wire = serde_json::to_value(project(&claude("default")).modes.unwrap()).unwrap();
        assert_eq!(wire["ask_first"], "default");
    }

    #[test]
    fn untagged_and_unknown_kinds_pass_through() {
        let opts = vec![select(
            "mode",
            "mode",
            "default",
            vec![
                value("default", "Default", None),
                value("yolo", "YOLO", None),
                value("x", "X", Some("future_kind")),
            ],
        )];
        let modes = project(&opts).modes.unwrap();
        assert_eq!(modes.values[1].kind, None);
        assert_eq!(modes.values[2].kind.as_deref(), Some("future_kind"));
    }

    #[test]
    fn resolves_a_mode_by_its_native_id() {
        let by_id = |id: &str| OptionsRequest {
            mode_id: Some(id.into()),
            ..Default::default()
        };
        assert_eq!(
            resolve(&claude("default"), &by_id("acceptEdits")).unwrap(),
            sets(&[("mode", "acceptEdits")])
        );
        assert!(resolve(&claude("auto"), &by_id("auto")).unwrap().is_empty());
        let err = resolve(&claude("default"), &by_id("yolo")).unwrap_err();
        assert_eq!(err.code, "option_unavailable");
        // Full access leaves Codex's plan switch alone.
        assert_eq!(
            resolve(&codex("agent", "plan"), &by_id("agent-full-access")).unwrap(),
            sets(&[("mode", "agent-full-access")])
        );
    }

    #[test]
    fn resolves_codex_plan_as_its_own_switch() {
        let plan = |on| OptionsRequest {
            plan: Some(on),
            ..Default::default()
        };
        assert_eq!(
            resolve(&codex("agent", "default"), &plan(true)).unwrap(),
            sets(&[("collaboration_mode", "plan")])
        );
        assert_eq!(
            resolve(&codex("agent", "plan"), &plan(false)).unwrap(),
            sets(&[("collaboration_mode", "default")])
        );
        assert!(resolve(&claude("default"), &plan(false)).unwrap().is_empty());
        assert_eq!(resolve(&claude("default"), &plan(true)).unwrap_err().code, "option_unavailable");
    }

    #[tokio::test]
    async fn a_stored_grok_catalog_shows_no_modes() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        let old = vec![select(
            "reasoning_effort",
            "mode",
            "high",
            vec![value("low", "Low", None), value("high", "High", None)],
        )];
        write_json(&db.conn, &agent_key("grok"), &old).await;
        let p = for_new_session(&db.conn, "grok").await.unwrap();
        assert!(p.modes.is_none());
        assert_eq!(p.effort.unwrap().current, "high");
    }

    /// Gemini's ACP session modes: no `mode` config option, untagged values.
    pub(crate) fn gemini(current: &str) -> SessionModeStateInfo {
        SessionModeStateInfo {
            current_mode_id: current.into(),
            available_modes: ["default", "autoEdit", "yolo"]
                .map(|id| SessionModeInfo {
                    id: id.into(),
                    name: id.into(),
                    description: None,
                    kind: None,
                })
                .into(),
        }
    }

    #[test]
    fn acp_modes_are_the_mode_list_without_a_mode_option() {
        let model = vec![select("model", "model", "m", vec![value("m", "M", None)])];
        let p = project(&native_options(Some(&model), Some(&gemini("yolo"))));
        let modes = p.modes.unwrap();
        assert_eq!(modes.current, "yolo");
        assert_eq!(
            modes.values.iter().map(|v| v.value.as_str()).collect::<Vec<_>>(),
            ["default", "autoEdit", "yolo"]
        );
        assert_eq!(p.model.unwrap().current, "m");
        let by_id = OptionsRequest {
            mode_id: Some("autoEdit".into()),
            ..Default::default()
        };
        assert_eq!(
            resolve(&native_options(None, Some(&gemini("default"))), &by_id).unwrap(),
            sets(&[(ACP_MODE_ID, "autoEdit")])
        );
    }

    #[test]
    fn config_mode_wins_over_acp_modes() {
        let both = native_options(Some(&claude("default")), Some(&gemini("yolo")));
        assert!(both.iter().all(|o| o.id != ACP_MODE_ID));
        assert_eq!(project(&both).modes.unwrap().current, "default");
    }

    #[test]
    fn take_acp_mode_moves_the_acp_mode_out_of_config_values() {
        let mut values: BTreeMap<String, String> =
            [(ACP_MODE_ID.to_string(), "yolo".to_string()), ("model".into(), "m".into())].into();
        assert_eq!(take_acp_mode(&mut values).as_deref(), Some("yolo"));
        assert_eq!(values, [("model".to_string(), "m".to_string())].into());
    }

    /// codex-acp starts in the preset `~/.codex/config.toml` maps to: a new
    /// chat shows that mode, full access included, and starts in it.
    #[tokio::test]
    async fn a_new_codex_chat_shows_the_mode_its_config_starts_it_in() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        remember_agent_report(&db.conn, "codex", &codex("agent", "default")).await;
        let _config = configured_start_for_test("codex", "agent-full-access");
        let modes = for_new_session(&db.conn, "codex").await.unwrap().modes.unwrap();
        assert_eq!(modes.current, "agent-full-access");
        let current = modes.values.iter().find(|v| v.value == modes.current).unwrap();
        assert_eq!(current.kind.as_deref(), Some("full_access"));
        assert_eq!(predicted_start(&db.conn, "codex").await.as_deref(), Some("agent-full-access"));
        // Other agents start as the catalog shows.
        remember_agent_report(&db.conn, "claude_code", &claude("default")).await;
        assert_eq!(predicted_start(&db.conn, "claude_code").await, None);
    }

    /// codex-acp starts at the speed `service_tier` in `~/.codex/config.toml`
    /// gives where the model offers it: a new chat shows that speed.
    #[tokio::test]
    async fn a_new_codex_chat_shows_the_speed_its_config_starts_it_at() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        remember_agent_report(&db.conn, "codex", &codex_with_speed("off")).await;
        let _config = configured_speed_for_test("codex", "fast");
        assert_eq!(for_new_session(&db.conn, "codex").await.unwrap().speed.unwrap().current, "fast");
        assert_eq!(speed_by_model(&db.conn, "codex").await["gpt-5.5"].as_ref().unwrap().current, "fast");
        assert_eq!(predicted_speed(&db.conn, "codex", "gpt-5.5").await.as_deref(), Some("fast"));
        assert_eq!(predicted_speed(&db.conn, "codex", "unknown").await, None);
        assert_eq!(predicted_speed(&db.conn, "claude_code", "opus[1m]").await, None);
    }

    #[tokio::test]
    async fn a_config_speed_the_model_lacks_starts_at_its_default() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        let mut options = codex("agent", "default");
        options.push(select("fast-mode", "speed", "fast", vec![value("off", "Standard", None), value("fast", "Fast", None)]));
        remember_agent_report(&db.conn, "codex", &options).await;
        let _config = configured_speed_for_test("codex", "ultrafast");
        assert_eq!(for_new_session(&db.conn, "codex").await.unwrap().speed.unwrap().current, "off");
        assert_eq!(speed_by_model(&db.conn, "codex").await["gpt-5.5"].as_ref().unwrap().current, "off");
        assert_eq!(predicted_speed(&db.conn, "codex", "gpt-5.5").await, None);
    }

    #[tokio::test]
    async fn a_config_mode_the_agent_does_not_list_is_not_shown() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        remember_agent_report(&db.conn, "codex", &codex("agent", "default")).await;
        let _config = configured_start_for_test("codex", "retired");
        assert_eq!(for_new_session(&db.conn, "codex").await.unwrap().modes.unwrap().current, "workspace-write");
        assert_eq!(predicted_start(&db.conn, "codex").await, None);
    }

    /// Grok's effort was tagged `mode` before revision 71, so every Grok model
    /// was learned as having none. Those are forgotten once, to be learned again.
    #[tokio::test]
    async fn grok_efforts_learned_while_mistagged_are_forgotten_once() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        let effort = select("reasoning_effort", "thought_level", "high", vec![value("low", "Low", None), value("high", "High", None)]);
        let saved: ModelEfforts = [("grok-4.5".to_string(), None), ("grok-5".to_string(), Some(effort))].into();
        write_json(&db.conn, &model_effort_key("grok"), &saved).await;
        forget_mistagged_grok_efforts(&db.conn).await;
        let listed = effort_by_model(&db.conn, "grok").await;
        assert!(!listed.contains_key("grok-4.5"), "{listed:?}");
        assert!(listed.get("grok-5").unwrap().is_some());
        // Once only: a model since learned without effort keeps that.
        let mut now = model_efforts(&db.conn, "grok").await;
        now.insert("grok-mini".into(), None);
        write_json(&db.conn, &model_effort_key("grok"), &now).await;
        forget_mistagged_grok_efforts(&db.conn).await;
        assert_eq!(effort_by_model(&db.conn, "grok").await.get("grok-mini"), Some(&None));
    }

    /// codex-acp 2.16's `fast-mode` select (category `speed`), with the speeds
    /// the current model supports.
    pub(crate) fn codex_speed(current: &str) -> SessionConfigOptionInfo {
        select(
            "fast-mode",
            "speed",
            current,
            vec![value("off", "Standard", None), value("fast", "Fast", None), value("ultrafast", "Ultrafast", None)],
        )
    }

    pub(crate) fn codex_with_speed(speed: &str) -> Vec<SessionConfigOptionInfo> {
        let mut options = codex("agent", "default");
        options.push(codex_speed(speed));
        options
    }

    #[test]
    fn projects_and_resolves_the_agents_own_speed() {
        let speed = project(&codex_with_speed("fast")).speed.unwrap();
        assert_eq!(speed.current, "fast");
        assert_eq!(speed.values.iter().map(|v| v.label.as_str()).collect::<Vec<_>>(), ["Standard", "Fast", "Ultrafast"]);
        assert!(project(&codex("agent", "default")).speed.is_none());
        // Claude's boolean fast mode is not a speed.
        assert!(project(&claude("default")).speed.is_none());
        assert_eq!(project(&claude("default")).fast, Some(false));
        let by = |v: &str| OptionsRequest {
            speed: Some(v.into()),
            ..Default::default()
        };
        assert_eq!(resolve(&codex_with_speed("off"), &by("fast")).unwrap(), sets(&[("fast-mode", "fast")]));
        assert!(resolve(&codex_with_speed("fast"), &by("fast")).unwrap().is_empty());
        let err = resolve(&codex_with_speed("off"), &by("turbo")).unwrap_err();
        assert_eq!(err.details.unwrap(), serde_json::json!({"option": "speed", "value": "turbo"}));
        assert_eq!(resolve(&codex("agent", "default"), &by("fast")).unwrap_err().code, "option_unavailable");
        assert!(!by("fast").is_empty());
        // A speed the session holds is replayed on respawn.
        assert_eq!(Native::of(&codex_with_speed("fast")).tracked_values().get("fast-mode").map(String::as_str), Some("fast"));
    }

    #[tokio::test]
    async fn new_sessions_start_at_the_agents_own_speed() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        remember_agent_report(&db.conn, "codex", &codex_with_speed("ultrafast")).await;
        // The last chat's speed is not carried into a new one.
        assert_eq!(for_new_session(&db.conn, "codex").await.unwrap().speed.unwrap().current, "off");
        let asked = OptionsRequest {
            speed: Some("fast".into()),
            ..Default::default()
        };
        let values = preferred_for_start(&db.conn, AgentType::Codex, &asked).await.unwrap().unwrap();
        assert_eq!(values.get("fast-mode").map(String::as_str), Some("fast"));
        let none = preferred_for_start(&db.conn, AgentType::Codex, &OptionsRequest::default()).await.unwrap().unwrap();
        assert!(!none.contains_key("fast-mode"));
    }

    /// A catalog saved before per-model speeds were kept has a speed select
    /// but no model's speeds: no Speed row until they are learned again, and
    /// the agent is asked once to learn them.
    #[tokio::test]
    async fn speeds_of_a_model_not_learned_yet_are_not_offered() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        write_json(&db.conn, &agent_key("codex"), &codex_with_speed("fast")).await;
        assert!(for_new_session(&db.conn, "codex").await.unwrap().speed.is_none());
        let asked = OptionsRequest {
            speed: Some("fast".into()),
            ..Default::default()
        };
        assert_eq!(preferred_for_start(&db.conn, AgentType::Codex, &asked).await.unwrap_err().code, "option_unavailable");
        assert!(needs_speed_relearn(&db.conn, "codex").await);
        assert!(!needs_speed_relearn(&db.conn, "codex").await, "asked once");
        // Once a session reports, its model's speeds show.
        remember_agent_report(&db.conn, "codex", &codex_with_speed("off")).await;
        assert_eq!(for_new_session(&db.conn, "codex").await.unwrap().speed.unwrap().current, "off");
        // Agents without speeds never ask.
        remember_agent_report(&db.conn, "claude_code", &claude("default")).await;
        assert!(!needs_speed_relearn(&db.conn, "claude_code").await);
    }

    /// Speed belongs to the model, as effort does: a model without speeds
    /// refuses one up front, and New session lists each model's own.
    #[tokio::test]
    async fn speed_belongs_to_the_model() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        let mut mini = codex("agent", "default");
        mini[2] = select("model", "model", "mini", vec![value("gpt-5.5", "GPT-5.5", None), value("mini", "Mini", None)]);
        let mut full = codex_with_speed("off");
        full[2] = select("model", "model", "gpt-5.5", vec![value("gpt-5.5", "GPT-5.5", None), value("mini", "Mini", None)]);
        remember_agent_report(&db.conn, "codex", &full).await;
        remember_agent_report(&db.conn, "codex", &mini).await;
        let listed = speed_by_model(&db.conn, "codex").await;
        assert_eq!(listed.get("mini"), Some(&None));
        assert_eq!(listed.get("gpt-5.5").unwrap().as_ref().unwrap().values.len(), 3);
        let on = |model: &str| OptionsRequest {
            model: Some(model.into()),
            speed: Some("fast".into()),
            ..Default::default()
        };
        let err = preferred_for_start(&db.conn, AgentType::Codex, &on("mini")).await.unwrap_err();
        assert_eq!(err.details.unwrap()["option"], "speed");
        let ok = preferred_for_start(&db.conn, AgentType::Codex, &on("gpt-5.5")).await.unwrap().unwrap();
        assert_eq!(ok.get("fast-mode").map(String::as_str), Some("fast"));
    }

    #[test]
    fn a_new_claude_chat_asked_for_a_mode_keeps_it() {
        let asked = OptionsRequest {
            mode_id: Some("acceptEdits".into()),
            ..Default::default()
        };
        assert_eq!(ask_first_start(AgentType::ClaudeCode, &claude("auto"), &asked), None);
    }

    #[tokio::test]
    async fn new_sessions_show_the_mode_they_start_in() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        remember_agent_report(&db.conn, "claude_code", &claude("bypassPermissions")).await;
        remember_agent_report(&db.conn, "codex", &codex("agent-full-access", "plan")).await;
        let claude_new = for_new_session(&db.conn, "claude_code").await.unwrap();
        assert_eq!(claude_new.modes.unwrap().current, "default");
        let codex_new = for_new_session(&db.conn, "codex").await.unwrap();
        assert_eq!(codex_new.modes.unwrap().current, "workspace-write");
        assert_eq!(codex_new.plan, Some(false));
    }

    #[tokio::test]
    async fn a_new_session_starts_on_the_mode_it_asked_for() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        remember_agent_report(&db.conn, "claude_code", &claude("default")).await;
        let asked = OptionsRequest {
            mode_id: Some("acceptEdits".into()),
            ..Default::default()
        };
        let values = preferred_for_start(&db.conn, AgentType::ClaudeCode, &asked).await.unwrap().unwrap();
        assert_eq!(values.get("mode").map(String::as_str), Some("acceptEdits"));
        let bad = OptionsRequest {
            mode_id: Some("yolo".into()),
            ..Default::default()
        };
        assert_eq!(
            preferred_for_start(&db.conn, AgentType::ClaudeCode, &bad).await.unwrap_err().code,
            "option_unavailable"
        );
        // Asked for none, it is set live from the mode the agent really
        // starts in (`ask_first_start`).
        let none = preferred_for_start(&db.conn, AgentType::ClaudeCode, &OptionsRequest::default()).await.unwrap();
        assert_eq!(none, None);
    }

    #[test]
    fn plans_by_kind_or_by_the_codex_switch() {
        assert!(is_planning(&claude("plan")));
        assert!(!is_planning(&claude("bypassPermissions")));
        assert!(is_planning(&codex("agent-full-access", "plan")));
        assert!(!is_planning(&codex("agent", "default")));
        assert_eq!(mode_of_kind(&claude("default"), FULL_ACCESS).as_deref(), Some("bypassPermissions"));
        assert_eq!(mode_of_kind(&codex("agent", "default"), PLAN), None);
    }

    #[test]
    fn options_say_whether_the_chat_can_be_rewound() {
        assert!(agent_rewinds_chat("codex"));
        assert!(agent_rewinds_chat("claude_code"));
        assert!(agent_rewinds_chat("deepseek"));
        assert!(!agent_rewinds_chat("gemini"));
        assert!(!agent_rewinds_chat("custom:mine"));
        assert!(!agent_rewinds_chat("nonsense"));
        let unknown = serde_json::to_value(SessionOptions::default()).unwrap();
        assert!(unknown.get("can_rewind_chat").is_none(), "{unknown}");
        let known = SessionOptions {
            can_rewind_chat: Some(false),
            ..Default::default()
        };
        assert_eq!(serde_json::to_value(known).unwrap()["can_rewind_chat"], false);
    }

    #[tokio::test]
    async fn a_root_workspace_session_cannot_rewind_its_chat() {
        use crate::db::test_helpers::{
            fresh_in_memory_db, seed_conversation, seed_folder, seed_worktree_folder,
        };
        let db = fresh_in_memory_db().await;
        let row = |id: i32| {
            let conn = db.conn.clone();
            async move {
                <conversation::Entity as sea_orm::EntityTrait>::find_by_id(id)
                    .one(&conn)
                    .await
                    .unwrap()
                    .unwrap()
            }
        };
        let root = seed_folder(&db, "/tmp/rewind-root").await;
        let worktree = seed_worktree_folder(&db, "/tmp/rewind-worktree").await;
        let in_root = row(seed_conversation(&db, root, AgentType::Codex).await).await;
        let in_worktree = row(seed_conversation(&db, worktree, AgentType::Codex).await).await;
        let gemini = row(seed_conversation(&db, worktree, AgentType::Gemini).await).await;

        assert!(!rewinds_chat(&db.conn, &in_root).await);
        assert!(rewinds_chat(&db.conn, &in_worktree).await);
        assert!(!rewinds_chat(&db.conn, &gemini).await);
    }

    fn value(value: &str, name: &str, kind: Option<&str>) -> SessionConfigSelectOptionInfo {
        SessionConfigSelectOptionInfo {
            value: value.into(),
            name: name.into(),
            description: None,
            kind: kind.map(str::to_string),
        }
    }

    fn select(
        id: &str,
        category: &str,
        current: &str,
        values: Vec<SessionConfigSelectOptionInfo>,
    ) -> SessionConfigOptionInfo {
        SessionConfigOptionInfo {
            id: id.into(),
            name: id.into(),
            description: None,
            category: Some(category.into()),
            kind: SessionConfigKindInfo::Select(SessionConfigSelectInfo {
                current_value: current.into(),
                options: values,
                groups: vec![],
            }),
            recommended_value: None,
        }
    }

    /// Claude (`claude-agent-acp` 0.79) as captured live.
    pub(crate) fn claude(mode: &str) -> Vec<SessionConfigOptionInfo> {
        vec![
            select(
                "mode",
                "mode",
                mode,
                vec![
                    value("default", "Manual", Some("standard")),
                    value("acceptEdits", "Accept edits", Some("standard")),
                    value("plan", "Plan", Some("plan")),
                    value("auto", "Auto", Some("auto_review")),
                    value("bypassPermissions", "Bypass permissions", Some("full_access")),
                ],
            ),
            select(
                "model",
                "model",
                "opus[1m]",
                vec![value("opus[1m]", "Opus 5", None), value("haiku", "Haiku 4.5", None)],
            ),
            select(
                "effort",
                "thought_level",
                "high",
                vec![value("low", "Low", None), value("high", "High", None)],
            ),
            SessionConfigOptionInfo {
                id: "fast".into(),
                name: "Fast".into(),
                description: None,
                category: Some("model_config".into()),
                kind: SessionConfigKindInfo::Boolean(SessionConfigBooleanInfo {
                    current_value: false,
                }),
                recommended_value: None,
            },
        ]
    }

    /// `options` without their full-access mode value.
    pub(crate) fn drop_full_access(options: &mut [SessionConfigOptionInfo]) {
        if let SessionConfigKindInfo::Select(s) = &mut options[0].kind {
            s.options.retain(|v| v.kind.as_deref() != Some(FULL_ACCESS));
        }
    }

    /// Codex (`codex-acp` 2.4.0) as captured live.
    pub(crate) fn codex(mode: &str, collaboration: &str) -> Vec<SessionConfigOptionInfo> {
        vec![
            select(
                "mode",
                "mode",
                mode,
                vec![
                    value("read-only", "Read-only", Some("standard")),
                    value("workspace-write", "Workspace access", Some("standard")),
                    value("agent", "Auto review", Some("auto_review")),
                    value("agent-full-access", "Full access", Some("full_access")),
                ],
            ),
            select(
                "collaboration_mode",
                "collaboration_mode",
                collaboration,
                vec![value("default", "Default", None), value("plan", "Plan", None)],
            ),
            select("model", "model", "gpt-5.5", vec![value("gpt-5.5", "GPT-5.5", None)]),
        ]
    }

    fn sets(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn projects_claude_options() {
        let p = project(&claude("default"));
        assert_eq!(p.model.as_ref().unwrap().current, "opus[1m]");
        assert_eq!(p.model.as_ref().unwrap().values[1].label, "Haiku 4.5");
        assert_eq!(p.effort.as_ref().unwrap().current, "high");
    }

    /// claude-agent-acp 0.101.0 starts in `auto`; a new Claude chat asked for
    /// no mode goes to Manual, one that asked keeps its pick, and other agents
    /// start as they start.
    #[test]
    fn a_new_claude_chat_starts_asking_first() {
        let none = OptionsRequest::default();
        let set = |pairs: &[(&str, &str)]| Some((pairs[0].0.to_string(), pairs[0].1.to_string()));
        assert_eq!(ask_first_start(AgentType::ClaudeCode, &claude("auto"), &none), set(&[("mode", "default")]));
        assert_eq!(ask_first_start(AgentType::ClaudeCode, &claude("default"), &none), None);
        assert_eq!(ask_first_start(AgentType::ClaudeCode, &claude("acceptEdits"), &none), None);
        for mode in ["default", "plan", "bypassPermissions"] {
            let asked = OptionsRequest {
                mode_id: Some(mode.into()),
                ..Default::default()
            };
            assert_eq!(ask_first_start(AgentType::ClaudeCode, &claude("auto"), &asked), None, "{mode}");
        }
        assert_eq!(ask_first_start(AgentType::Codex, &codex("agent", "default"), &none), None);
    }

    #[test]
    fn only_a_plan_switch_is_unenforced_plan_mode() {
        assert!(in_unenforced_plan(&codex("agent", "plan")));
        assert!(!in_unenforced_plan(&codex("agent", "default")));
        // Claude's plan mode blocks edits itself.
        assert!(!in_unenforced_plan(&claude("plan")));
        assert!(!in_unenforced_plan(&[]));
    }

    #[test]
    fn no_mode_without_a_choice() {
        let options = vec![select("model", "model", "m", vec![value("m", "M", None)])];
        assert!(project(&options).modes.is_none());
        let plan = OptionsRequest {
            mode_id: Some("plan".into()),
            ..Default::default()
        };
        assert_eq!(resolve(&options, &plan).unwrap_err().code, "option_unavailable");
        let empty = vec![select("mode", "mode", "", vec![])];
        assert!(project(&empty).modes.is_none());
    }

    #[test]
    fn rejects_values_the_agent_does_not_offer() {
        let bad_model = OptionsRequest {
            model: Some("bogus".into()),
            ..Default::default()
        };
        let err = resolve(&claude("default"), &bad_model).unwrap_err();
        assert_eq!(err.code, "option_unavailable");
        let effort = OptionsRequest {
            effort: Some("low".into()),
            ..Default::default()
        };
        assert!(resolve(&codex("agent", "default"), &effort).is_err());
        let both = OptionsRequest {
            model: Some("haiku".into()),
            effort: Some("low".into()),
            ..Default::default()
        };
        assert_eq!(
            resolve(&claude("default"), &both).unwrap(),
            sets(&[("model", "haiku"), ("effort", "low")])
        );
    }

    #[test]
    fn an_idle_session_never_inherits_another_sessions_mode() {
        // The catalog was last advertised by a session running unattended.
        let catalog = claude("bypassPermissions");
        let fresh = Stored::default();
        assert_eq!(project(&idle_options(catalog.clone(), &fresh)).modes.unwrap().current, "default");
        // Its own stored mode still wins.
        let own = Stored {
            values: [("mode".to_string(), "plan".to_string())].into(),
            normal_mode: None,
        };
        assert_eq!(project(&idle_options(catalog, &own)).modes.unwrap().current, "plan");
    }

    #[test]
    fn overlay_replays_only_offered_values() {
        let values: BTreeMap<String, String> = [
            ("model".to_string(), "haiku".to_string()),
            ("effort".to_string(), "retired".to_string()),
        ]
        .into();
        let p = project(&overlay(claude("default"), &values));
        assert_eq!(p.model.unwrap().current, "haiku");
        assert_eq!(p.effort.unwrap().current, "high");
    }

    #[test]
    fn maps_claude_plan_exit_choices_to_modes() {
        let claude = AgentType::ClaudeCode;
        assert_eq!(mode_after_plan_exit(claude, "exit-plan-default"), Some("default"));
        assert_eq!(mode_after_plan_exit(claude, "exit-plan-accept-edits"), Some("acceptEdits"));
        assert_eq!(mode_after_plan_exit(claude, "exit-plan-bypass"), Some("bypassPermissions"));
        assert_eq!(mode_after_plan_exit(claude, "reject"), None);
        assert_eq!(mode_after_plan_exit(AgentType::Codex, "exit-plan-default"), None);
    }

    #[test]
    fn tracks_normal_mode_and_values() {
        let mut stored = Stored::default();
        stored.values = Native::of(&claude("acceptEdits")).tracked_values();
        remember_normal(&mut stored, &claude("acceptEdits"));
        assert_eq!(stored.normal_mode.as_deref(), Some("acceptEdits"));
        assert_eq!(stored.values.get("mode").map(String::as_str), Some("acceptEdits"));
        assert_eq!(stored.values.get("fast").map(String::as_str), Some("false"));
        stored.values = Native::of(&claude("plan")).tracked_values();
        remember_normal(&mut stored, &claude("plan"));
        assert_eq!(stored.normal_mode.as_deref(), Some("acceptEdits"));
    }

    /// `options` with fast mode switched `on`.
    fn with_fast(mut options: Vec<SessionConfigOptionInfo>, on: bool) -> Vec<SessionConfigOptionInfo> {
        for option in &mut options {
            if let SessionConfigKindInfo::Boolean(b) = &mut option.kind {
                b.current_value = on;
            }
        }
        options
    }

    #[test]
    fn projects_and_resolves_fast_mode() {
        let fast = |on: bool| OptionsRequest {
            fast: Some(on),
            ..Default::default()
        };
        assert_eq!(project(&claude("default")).fast, Some(false));
        assert_eq!(project(&with_fast(claude("default"), true)).fast, Some(true));
        assert_eq!(project(&codex("agent", "default")).fast, None);

        assert_eq!(resolve(&claude("default"), &fast(true)).unwrap(), sets(&[("fast", "true")]));
        assert!(resolve(&claude("default"), &fast(false)).unwrap().is_empty());
        // Off is what an agent without fast mode runs already; on is refused.
        assert!(resolve(&codex("agent", "default"), &fast(false)).unwrap().is_empty());
        let err = resolve(&codex("agent", "default"), &fast(true)).unwrap_err();
        assert_eq!(err.details.unwrap()["option"], "fast");
    }

    /// The Fast switch as adapters send it to Zwiim, which does not advertise
    /// boolean config options: a select of exactly `off` / `on`, tagged
    /// `speed` (claude-agent-acp 0.119.2's `fast`, codex-acp ≤ 2.15's
    /// `fast-mode`).
    pub(crate) fn on_off(id: &str, on: bool) -> SessionConfigOptionInfo {
        select(id, "speed", if on { "on" } else { "off" }, vec![value("off", "Off", None), value("on", "On", None)])
    }

    #[tokio::test]
    async fn an_on_off_speed_select_is_the_fast_switch() {
        // claude-agent-acp 0.119.2: `fast`, not a second Speed row.
        let mut claude_now = claude("default");
        claude_now.retain(|o| o.id != "fast");
        claude_now.push(on_off("fast", false));
        let p = project(&claude_now);
        assert_eq!(p.fast, Some(false));
        assert!(p.speed.is_none());
        let on = OptionsRequest {
            fast: Some(true),
            ..Default::default()
        };
        assert_eq!(resolve(&claude_now, &on).unwrap(), sets(&[("fast", "on")]));
        let mut claude_on = claude_now.clone();
        *claude_on.last_mut().unwrap() = on_off("fast", true);
        assert_eq!(project(&claude_on).fast, Some(true));
        assert_eq!(Native::of(&claude_on).tracked_values().get("fast").map(String::as_str), Some("on"));
        // codex-acp ≤ 2.15: `fast-mode`, found by its category.
        let mut options = codex("agent", "default");
        options.push(on_off("fast-mode", false));
        assert_eq!(project(&options).fast, Some(false));
        assert!(project(&options).speed.is_none());
        assert_eq!(resolve(&options, &on).unwrap(), sets(&[("fast-mode", "on")]));
        // A real speed select stays the Speed row, next to the switch.
        let mut mixed = options.clone();
        mixed.push(codex_speed("fast"));
        assert_eq!(project(&mixed).fast, Some(false));
        assert_eq!(project(&mixed).speed.unwrap().current, "fast");
        // `fast` wins where both are sent.
        let mut both = claude("default");
        both.push(on_off("fast-mode", true));
        assert_eq!(project(&both).fast, Some(false));
        assert_eq!(resolve(&both, &on).unwrap(), sets(&[("fast", "true")]));
        // Learned per model, and sent on start by its own id and value.
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        remember_agent_report(&db.conn, "codex", &options).await;
        assert_eq!(fast_by_model(&db.conn, "codex").await.get("gpt-5.5"), Some(&true));
        let start = OptionsRequest {
            model: Some("gpt-5.5".into()),
            fast: Some(true),
            ..Default::default()
        };
        let values = preferred_for_start(&db.conn, AgentType::Codex, &start).await.unwrap().unwrap();
        assert_eq!(values.get("fast-mode").map(String::as_str), Some("on"));
        let off = OptionsRequest {
            model: Some("gpt-5.5".into()),
            fast: Some(false),
            ..Default::default()
        };
        let values = preferred_for_start(&db.conn, AgentType::Codex, &off).await.unwrap().unwrap();
        assert_eq!(values.get("fast-mode").map(String::as_str), Some("off"));
    }

    /// claude-agent-acp 0.119.2's fast mode, as the dev Host stored it.
    fn claude_fast_select() -> SessionConfigOptionInfo {
        serde_json::from_value(serde_json::json!({"id": "fast", "name": "Fast mode",
            "description": "Faster responses on supported models", "category": "speed",
            "kind": {"type": "select", "current_value": "off", "groups": [],
                "options": [{"value": "off", "name": "Off", "description": null}, {"value": "on", "name": "On", "description": null}]}}))
        .unwrap()
    }

    /// Claude's fast mode was learned as a speed before it was known as the
    /// Fast switch: once, those entries move to fast mode.
    #[tokio::test]
    async fn claude_fast_learned_as_a_speed_moves_to_fast_mode() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        let speeds: ModelEfforts = [
            ("claude-opus-5-5".to_string(), Some(claude_fast_select())),
            ("sonnet".to_string(), None),
        ]
        .into();
        write_json(&db.conn, &model_speed_key("claude_code"), &speeds).await;
        let fast: BTreeMap<String, bool> = [("claude-opus-5-5".to_string(), false), ("sonnet".to_string(), false)].into();
        write_json(&db.conn, &model_fast_key("claude_code"), &fast).await;
        // Codex's real speeds stay.
        let codex_speeds: ModelEfforts = [("gpt-5.5".to_string(), Some(codex_speed("off")))].into();
        write_json(&db.conn, &model_speed_key("codex"), &codex_speeds).await;

        move_fast_learned_as_speed(&db.conn).await;
        assert_eq!(fast_by_model(&db.conn, "claude_code").await, [("claude-opus-5-5".into(), true), ("sonnet".into(), false)].into());
        assert_eq!(speed_by_model(&db.conn, "claude_code").await.get("claude-opus-5-5"), Some(&None));
        assert!(speed_by_model(&db.conn, "codex").await["gpt-5.5"].is_some());
        // Once only.
        write_json(&db.conn, &model_speed_key("claude_code"), &speeds).await;
        move_fast_learned_as_speed(&db.conn).await;
        assert!(speed_by_model(&db.conn, "claude_code").await["claude-opus-5-5"].is_some());

        // The live payload: the Fast switch, no Speed row, set with on/off, learned as fast.
        let mut live = claude("default");
        live.retain(|o| o.id != "fast");
        live.push(claude_fast_select());
        let p = project(&live);
        assert_eq!(p.fast, Some(false));
        assert!(p.speed.is_none());
        let on = OptionsRequest {
            fast: Some(true),
            ..Default::default()
        };
        assert_eq!(resolve(&live, &on).unwrap(), sets(&[("fast", "on")]));
        let learned = learn_model_fast(BTreeMap::new(), &live);
        assert_eq!(learned.get("opus[1m]"), Some(&true));
        assert!(learn_model_speed(ModelEfforts::new(), &live)["opus[1m]"].is_none());
    }

    #[test]
    fn fast_mode_is_replayed_like_the_other_values() {
        let values = Native::of(&with_fast(claude("default"), true)).tracked_values();
        assert_eq!(values.get("fast").map(String::as_str), Some("true"));
        assert_eq!(project(&overlay(claude("default"), &values)).fast, Some(true));
    }

    /// Claude on Haiku as captured live: the model switched, no effort, no fast.
    fn claude_on_haiku() -> Vec<SessionConfigOptionInfo> {
        let mut options = claude("default");
        options.retain(|o| o.id == "mode" || o.id == "model");
        if let SessionConfigKindInfo::Select(s) = &mut options[1].kind {
            s.current_value = "haiku".into();
        }
        options
    }

    #[test]
    fn a_haiku_session_keeps_effort_for_new_sessions() {
        let catalog = merge_catalog(Some(claude("default")), &claude_on_haiku());
        // Every supported effort value still starts a new session with it…
        for effort in ["low", "high"] {
            let request = OptionsRequest {
                model: Some("opus[1m]".into()),
                effort: Some(effort.into()),
                ..Default::default()
            };
            let mut fresh = catalog.clone();
            for option in &mut fresh {
                if let SessionConfigKindInfo::Select(s) = &mut option.kind {
                    s.current_value.clear();
                }
            }
            assert_eq!(
                resolve(&fresh, &request).unwrap(),
                sets(&[("model", "opus[1m]"), ("effort", effort)])
            );
        }
        // …and New Session still offers it, next to what the last session reported.
        let p = project(&catalog);
        assert_eq!(p.effort.unwrap().current, "high");
        assert_eq!(p.model.unwrap().current, "haiku");
    }

    #[test]
    fn a_real_mode_option_drops_a_kept_acp_mode_select() {
        let polluted = native_options(None, Some(&gemini("default")));
        let catalog = merge_catalog(Some(polluted), &claude("default"));
        assert!(catalog.iter().all(|o| o.id != ACP_MODE_ID));
        // An agent with only session modes keeps its own.
        let gemini_only = merge_catalog(None, &native_options(None, Some(&gemini("yolo"))));
        assert!(gemini_only.iter().any(|o| o.id == ACP_MODE_ID));
    }

    #[test]
    fn a_report_replaces_what_it_names() {
        let mut low = claude("plan");
        if let SessionConfigKindInfo::Select(s) = &mut low[2].kind {
            s.current_value = "low".into();
        }
        let catalog = merge_catalog(Some(claude("default")), &low);
        assert_eq!(catalog.len(), 4);
        assert_eq!(project(&catalog).effort.unwrap().current, "low");
        assert_eq!(merge_catalog(None, &claude_on_haiku()).len(), 2);
    }

    #[test]
    fn learns_the_effort_each_model_offers() {
        let efforts = learn_model_effort(ModelEfforts::new(), &claude("default"));
        let efforts = learn_model_effort(efforts, &claude_on_haiku());
        assert_eq!(efforts.get("opus[1m]").unwrap().as_ref().unwrap().id, "effort");
        assert!(efforts.get("haiku").unwrap().is_none());
        // Another Opus report updates Opus only.
        let efforts = learn_model_effort(efforts, &claude("plan"));
        assert_eq!(efforts.len(), 2);
        assert!(efforts.get("haiku").unwrap().is_none());
    }


    #[tokio::test]
    async fn new_sessions_get_each_models_own_effort() {
        use crate::db::test_helpers::fresh_in_memory_db;
        let db = fresh_in_memory_db().await;
        let claude_code = AgentType::ClaudeCode;
        let start = |model: &str, effort: Option<&str>| OptionsRequest {
            model: Some(model.into()),
            effort: effort.map(str::to_string),
            mode_id: Some("default".into()),
            ..Default::default()
        };
        remember_agent_report(&db.conn, "claude_code", &claude("default")).await;
        remember_agent_report(&db.conn, "claude_code", &claude_on_haiku()).await;

        let listed = effort_by_model(&db.conn, "claude_code").await;
        let opus = listed.get("opus[1m]").unwrap().as_ref().unwrap();
        assert_eq!(opus.values.iter().map(|v| v.value.as_str()).collect::<Vec<_>>(), ["low", "high"]);
        assert_eq!(listed.get("haiku"), Some(&None));
        // The agent-wide view keeps effort for the models that have it.
        assert!(for_new_session(&db.conn, "claude_code").await.unwrap().effort.is_some());

        // Haiku with an effort is refused up front instead of silently dropped…
        let err = preferred_for_start(&db.conn, claude_code, &start("haiku", Some("low")))
            .await
            .unwrap_err();
        assert_eq!(err.code, "option_unavailable");
        assert_eq!(err.details.unwrap()["option"], "effort");
        // …Haiku alone starts, and a model with effort still gets it.
        let haiku = preferred_for_start(&db.conn, claude_code, &start("haiku", None)).await.unwrap().unwrap();
        assert_eq!(haiku.get("model").map(String::as_str), Some("haiku"));
        assert!(!haiku.contains_key("effort"));
        let opus = preferred_for_start(&db.conn, claude_code, &start("opus[1m]", Some("low")))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(opus.get("effort").map(String::as_str), Some("low"));
        // A value the model doesn't offer is refused as before.
        let err = preferred_for_start(&db.conn, claude_code, &start("opus[1m]", Some("max")))
            .await
            .unwrap_err();
        assert_eq!(err.code, "option_unavailable");
        assert!(effort_by_model(&db.conn, "codex").await.is_empty());
        // Asked for no mode, it is checked up front but set live, from the
        // mode the agent really starts in (`ask_first_start`).
        let no_mode = OptionsRequest {
            model: Some("haiku".into()),
            ..Default::default()
        };
        assert_eq!(preferred_for_start(&db.conn, claude_code, &no_mode).await.unwrap(), None);
        let bad = OptionsRequest {
            effort: Some("low".into()),
            ..no_mode
        };
        assert!(preferred_for_start(&db.conn, claude_code, &bad).await.is_err());
    }

    #[tokio::test]
    async fn fast_mode_belongs_to_the_model_and_starts_off() {
        use crate::db::test_helpers::fresh_in_memory_db;
        let db = fresh_in_memory_db().await;
        let start = |model: &str, fast: bool| OptionsRequest {
            model: Some(model.into()),
            fast: Some(fast),
            mode_id: Some("default".into()),
            ..Default::default()
        };
        remember_agent_report(&db.conn, "claude_code", &with_fast(claude("default"), true)).await;
        remember_agent_report(&db.conn, "claude_code", &claude_on_haiku()).await;

        let listed = fast_by_model(&db.conn, "claude_code").await;
        assert_eq!(listed, BTreeMap::from([("haiku".into(), false), ("opus[1m]".into(), true)]));
        // The last session ran Haiku: a new one shows none, then off on Opus.
        assert_eq!(for_new_session(&db.conn, "claude_code").await.unwrap().fast, None);
        remember_agent_report(&db.conn, "claude_code", &with_fast(claude("default"), true)).await;
        assert_eq!(for_new_session(&db.conn, "claude_code").await.unwrap().fast, Some(false));

        // Off is sent even where the agent's last session held it off.
        remember_agent_report(&db.conn, "claude_code", &claude("default")).await;
        let opus = preferred_for_start(&db.conn, AgentType::ClaudeCode, &start("opus[1m]", false))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(opus.get("fast").map(String::as_str), Some("false"));
        let haiku = preferred_for_start(&db.conn, AgentType::ClaudeCode, &start("haiku", false))
            .await
            .unwrap()
            .unwrap();
        assert!(!haiku.contains_key("fast"));
        let err = preferred_for_start(&db.conn, AgentType::ClaudeCode, &start("haiku", true))
            .await
            .unwrap_err();
        assert_eq!(err.details.unwrap()["option"], "fast");
    }

    /// An agent's catalog comes from the model its first session started on; fast mode comes from any model that
    /// reports it. Learned on another model (the learning run switches through them all), the catalog keeps it,
    /// off, so a chat on that model whose agent is not running shows Fast, as a new chat does.
    #[tokio::test]
    async fn fast_mode_learned_on_another_model_shows_on_a_chat_not_running() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        // The first report: Haiku, no fast mode.
        remember_agent_report(&db.conn, "claude_code", &claude_on_haiku()).await;
        // Switched to Opus, which sends fast mode as claude-agent-acp does, on.
        let mut opus = claude("default");
        opus.retain(|o| o.id != "fast");
        opus.push(on_off("fast", true));
        remember_model_report(&db.conn, "claude_code", &opus).await;
        assert_eq!(fast_by_model(&db.conn, "claude_code").await.get("opus[1m]"), Some(&true));

        let on_opus = Stored {
            values: [("model".to_string(), "opus[1m]".to_string())].into(),
            normal_mode: None,
        };
        let view = idle_view(&db.conn, "claude_code", &on_opus, None).await.unwrap();
        assert_eq!(project(&view).fast, Some(false));
        // Still none on Haiku, which has none.
        let on_haiku = Stored {
            values: [("model".to_string(), "haiku".to_string())].into(),
            normal_mode: None,
        };
        let view = idle_view(&db.conn, "claude_code", &on_haiku, None).await.unwrap();
        assert_eq!(project(&view).fast, None);
    }

    /// A catalog saved before a model's fast mode was kept in it has none though a model is known to offer it:
    /// the agent is asked once to learn its options again.
    #[tokio::test]
    async fn a_catalog_missing_a_known_fast_mode_is_learned_again_once() {
        let db = crate::db::test_helpers::fresh_in_memory_db().await;
        remember_agent_report(&db.conn, "claude_code", &claude_on_haiku()).await;
        assert!(!needs_fast_relearn(&db.conn, "claude_code").await, "no model offers it");
        let fast: BTreeMap<String, bool> = [("opus[1m]".to_string(), true), ("haiku".to_string(), false)].into();
        write_json(&db.conn, &model_fast_key("claude_code"), &fast).await;
        assert!(needs_fast_relearn(&db.conn, "claude_code").await);
        assert!(!needs_fast_relearn(&db.conn, "claude_code").await, "asked once");
        // A catalog with fast mode never asks.
        remember_agent_report(&db.conn, "codex", &with_fast(claude("default"), false)).await;
        assert!(!needs_fast_relearn(&db.conn, "codex").await);
    }
}
