//! What a connector proxy asks of a connector (design r3 §3.3): the tools
//! an agent sees, when they change, and calls. Every refusal is a line for
//! the agent, delivered as a tool error.
//!
//! Every call is recorded (r3 §4.3), and decided by policy, asking the
//! user where it says to (r3 §5.1, §5.2). A session gets a proxy only for
//! the connectors it is offered.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use sea_orm::DatabaseConnection;
use serde_json::{json, Map, Value};
use tokio::sync::broadcast;

use super::ask::{store_failed, CallSession, Refusal};
use super::breaker::Admit;
use super::{Connectors, Pool, ValidateError};
use crate::connectors::credentials::CredentialError;
use crate::connectors::executions::{
    self, Execution, ExecutionError, NewCall, Outcome, RejectReason, Timings,
};
use crate::connectors::grants;
use crate::connectors::mcp::MCP_APP_MIME;
use crate::connectors::policy::{self, AllowedBy, Decision, DenyReason, Facts, ToolState};
use crate::connectors::store::{self, ConnectorStatus};
use crate::connectors::ui::{self, NewInstance, ShownApp, UiCard};
use crate::connectors::upstream::{
    CallFailure, CallOutput, ConnectorError, DispatchMark, ResourceText, ToolDefinition,
    UnknownCause, Upstream, UpstreamCall,
};

/// Who made a call: an agent through its proxy, or an MCP App the person is
/// using in a chat. Each may call only the tools the server shares with it,
/// and an app's call shows no new app: it draws in the one that made it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Caller {
    Agent,
    App,
}

/// Calls one connector may have in flight; another is refused at once.
pub(super) const CALL_SLOTS: usize = 4;

/// What a call told about its service, for the breaker.
enum Health {
    /// It answered, whatever it said.
    Answered,
    /// It couldn't be reached, timed out or dropped the call.
    Failed,
    /// The call ended before reaching it.
    Skipped,
}

/// Told to the agent while the breaker holds calls back: the facts, no
/// advice; the agent decides what to do.
fn paused(slug: &str, left: Duration) -> String {
    let failures = super::breaker::FAILURES;
    if left.is_zero() {
        return format!(
            "The {slug} service failed {failures} times in a row; one call is checking whether \
             it is back. Nothing was sent."
        );
    }
    let secs = left.as_secs() + u64::from(left.subsec_nanos() > 0);
    format!(
        "The {slug} service failed {failures} times in a row; calls to it are paused for \
         {secs} s. Nothing was sent."
    )
}

/// How long an app's page may take to read.
const APP_READ_TIMEOUT: Duration = Duration::from_secs(10);

/// An agent call of a tool with an MCP App, in a conversation to show it in.
struct AppCall {
    conversation_id: i32,
    tool: String,
    title: Option<String>,
    resource_uri: String,
    input: Map<String, Value>,
}

impl AppCall {
    fn of(
        session: &CallSession,
        tool: &ToolDefinition,
        input: &Map<String, Value>,
    ) -> Option<Self> {
        Some(Self {
            conversation_id: session.conversation_id?,
            tool: tool.name.clone(),
            title: tool.title.clone(),
            resource_uri: tool.ui.as_ref()?.resource_uri.clone()?,
            input: input.clone(),
        })
    }
}

/// Reads `app`'s page and keeps the app as the call showed it.
async fn keep_app(
    db: &DatabaseConnection,
    upstream: &dyn Upstream,
    connector_id: &str,
    execution_id: &str,
    app: &AppCall,
    result: &Value,
) -> Result<UiCard, String> {
    let page = tokio::time::timeout(APP_READ_TIMEOUT, upstream.read_resource(&app.resource_uri))
        .await
        .map_err(|_| "its page took too long to read".to_string())?
        .map_err(|e| e.to_string())?;
    let mime = page
        .mime_type
        .as_deref()
        .unwrap_or_default()
        .replace(' ', "");
    if !mime.eq_ignore_ascii_case(MCP_APP_MIME) {
        return Err(format!("its page is {mime:?}, not an MCP App"));
    }
    ui::record(
        db,
        NewInstance {
            conversation_id: app.conversation_id,
            connector_id,
            execution_id,
            tool_name: &app.tool,
            title: app.title.as_deref(),
            resource_uri: &app.resource_uri,
            html: &page.text,
            input: &app.input,
            result,
            csp: &page.csp,
        },
    )
    .await
    .map_err(|e| e.to_string())
}

/// How long one call may take before its outcome is unknown.
const CALL_TIMEOUT: Duration = Duration::from_secs(120);

/// Told to the agent when the keychain holding the connector's key won't
/// open. The connector stays as it is; the next call tries again.
const KEYCHAIN_LOCKED: &str = "The keychain on the Host's computer is locked, so the connector's key can't be read. Unlock it and try again.";

impl Connectors {
    /// Runs `tool` on connector `id`, with a record of the call (r3 §4.3).
    /// Anything that keeps it from running, or leaves its outcome unknown,
    /// comes back as a tool error that says so. A call whose request left
    /// the Host is never retried.
    pub async fn call(
        &self,
        session: &CallSession,
        id: &str,
        tool: &str,
        arguments: Map<String, Value>,
    ) -> CallOutput {
        self.call_as(Caller::Agent, session, id, tool, arguments)
            .await
    }

    /// Runs `tool` for an MCP App of connector `id` shown in `session`'s
    /// chat, as an agent's call is run: decided by the same grants and
    /// cards, with a record. Only the tools its server shares with apps.
    pub async fn call_from_app(
        &self,
        session: &CallSession,
        id: &str,
        tool: &str,
        arguments: Map<String, Value>,
    ) -> CallOutput {
        self.call_as(Caller::App, session, id, tool, arguments)
            .await
    }

    /// Reads `ui://` resource `uri` of connector `id` for an MCP App shown
    /// in `session`'s chat, where the connector may be used. An app's own
    /// resources only: reading one runs nothing, so nothing is asked, but a
    /// server's other resources (its files, say) are the agents' to ask for.
    pub async fn read_for_app(
        &self,
        session: &CallSession,
        id: &str,
        uri: &str,
    ) -> Result<ResourceText, String> {
        if !uri.starts_with("ui://") {
            return Err("An app reads only its own ui:// resources.".into());
        }
        let connector = store::connector(&self.db, id)
            .await
            .map_err(internal)?
            .ok_or_else(gone)?;
        let grant = grants::grant_for(
            &self.db,
            &connector.id,
            session.workspace_id.as_deref(),
            &session.agent,
        )
        .await
        .map_err(internal)?;
        if session.engine
            || grant.is_none()
            || !connector.enabled
            || connector.status != ConnectorStatus::Active
            || self.runtime(&connector.id).is_blocked()
        {
            return Err(format!(
                "The {} connector can't be used now.",
                connector.slug
            ));
        }
        let upstream = self
            .upstream_for(&session.session_id, &connector)
            .await
            .map_err(|(_, line)| line)?;
        let read = tokio::time::timeout(APP_READ_TIMEOUT, upstream.read_resource(uri))
            .await
            .map_err(|_| format!("{} took too long to answer.", connector.slug))?;
        match read {
            Ok(read) => Ok(read),
            Err(e) => Err(self.redacted(&connector, &e.to_string()).await),
        }
    }

    async fn call_as(
        &self,
        caller: Caller,
        session: &CallSession,
        id: &str,
        tool: &str,
        arguments: Map<String, Value>,
    ) -> CallOutput {
        let started = Instant::now();
        let connector = match store::connector(&self.db, id).await {
            Ok(Some(connector)) => connector,
            Ok(None) => return refusal(&gone()),
            Err(e) => return refusal(&internal(e)),
        };
        let tools = match store::listed(&self.db, id).await {
            Ok(tools) => tools,
            Err(e) => return refusal(&internal(e)),
        };
        let listed = tools.iter().find(|t| t.tool.name == tool);
        let hash = listed.map(|t| t.tool.hash());
        let app = listed
            .filter(|_| caller == Caller::Agent)
            .and_then(|t| AppCall::of(session, &t.tool, &arguments));
        let record = executions::receive(
            &self.db,
            NewCall {
                connector_id: id,
                session_id: Some(&session.session_id),
                tool_name: tool,
                schema_hash: hash.as_deref(),
                arguments: &arguments,
            },
        )
        .await;
        let record = match record {
            Ok(record) => {
                let id = record.id.clone();
                let _ = self.executions.send(record);
                Record::new(self.db.clone(), self.executions.clone(), id, started)
            }
            Err(e) => return refusal(&unrecorded(e)),
        };
        let (outcome, upstream_ms, output) = self
            .run(
                caller, session, &connector, listed, tool, arguments, &record,
            )
            .await;
        let detail = output.is_error.then(|| first_text(&output));
        let succeeded = matches!(outcome, Outcome::Succeeded);
        record.end(outcome, detail.as_deref(), upstream_ms).await;
        if let Some(app) = app.filter(|_| succeeded) {
            self.show_app(&session.session_id, &connector, &record.id, app, &output)
                .await;
        }
        output
    }

    /// Reads the app's page once the call has its result, in the
    /// background, and keeps the app for its chat. A page that can't be read
    /// or used only means no app: the agent already has the result.
    async fn show_app(
        &self,
        session_id: &str,
        connector: &store::Connector,
        execution_id: &str,
        app: AppCall,
        output: &CallOutput,
    ) {
        let upstream = match self.upstream_for(session_id, connector).await {
            Ok(upstream) => upstream,
            Err((_, line)) => {
                tracing::warn!("[connectors] no app for {}: {line}", connector.slug);
                return;
            }
        };
        let db = self.db.clone();
        let apps = self.apps.clone();
        let slug = connector.slug.clone();
        let connector_id = connector.id.clone();
        let execution_id = execution_id.to_string();
        let result = serde_json::to_value(output).expect("a call output serializes");
        self.app_reads.spawn(async move {
            let kept = keep_app(&db, &*upstream, &connector_id, &execution_id, &app, &result).await;
            match kept {
                Ok(card) => {
                    let _ = apps.send(ShownApp {
                        conversation_id: app.conversation_id,
                        card,
                    });
                }
                Err(e) => tracing::warn!("[connectors] no app for {slug}'s {}: {e}", app.tool),
            }
        });
    }

    /// Everything between receiving a call and its outcome: the outcome,
    /// the service's round trip, and what the agent is given.
    #[allow(clippy::too_many_arguments)]
    async fn run(
        &self,
        caller: Caller,
        session: &CallSession,
        connector: &store::Connector,
        listed: Option<&store::ListedTool>,
        tool: &str,
        arguments: Map<String, Value>,
        record: &Record,
    ) -> (Outcome, Option<Duration>, CallOutput) {
        let rejected = |reason, line: String| (Outcome::Rejected(reason), None, refusal(&line));
        if !connector.enabled {
            return rejected(
                RejectReason::Unavailable,
                format!(
                    "The {} connector is turned off; nothing was sent.",
                    connector.slug
                ),
            );
        }
        if connector.status != ConnectorStatus::Active || self.runtime(&connector.id).is_blocked() {
            return rejected(
                RejectReason::Unavailable,
                format!(
                    "The {} connector is {}; nothing was sent.",
                    connector.slug, connector.status
                ),
            );
        }
        let Some(listed) = listed else {
            return rejected(
                RejectReason::NotExposed,
                format!(
                    "The {} connector has no tool named {tool:?}; nothing was sent.",
                    connector.slug
                ),
            );
        };
        // The switch is the agents': an app-only tool has none.
        if !listed.enabled && listed.tool.for_agents() {
            return rejected(
                RejectReason::NotExposed,
                format!(
                    "The {} connector's {tool:?} tool is turned off; nothing was sent.",
                    connector.slug
                ),
            );
        }
        let shared = match caller {
            Caller::Agent => listed.tool.for_agents(),
            Caller::App => listed.tool.ui.as_ref().is_none_or(|ui| ui.for_app()),
        };
        if !shared {
            let only = match caller {
                Caller::Agent => "its app",
                Caller::App => "agents",
            };
            return rejected(
                RejectReason::NotExposed,
                format!(
                    "The {} connector's {tool:?} tool is for {only} only; nothing was sent.",
                    connector.slug
                ),
            );
        }
        let listed = &listed.tool;
        let decided_by = match self
            .permit(session, connector, listed, &arguments, record)
            .await
        {
            Ok(by) => by,
            Err((outcome, line)) => return (outcome, None, refusal(&line)),
        };
        if let Err(e) = executions::decided(&self.db, &record.id, &decided_by).await {
            return rejected(RejectReason::NotSent, unrecorded(e));
        }
        let runtime = self.runtime(&connector.id);
        // No queue: a connector already this busy refuses at once, so the
        // agent is never kept waiting.
        let Ok(_slot) = runtime.slots.clone().try_acquire_owned() else {
            return rejected(
                RejectReason::NotSent,
                format!(
                    "The {} connector already has {CALL_SLOTS} calls running; nothing was sent.",
                    connector.slug
                ),
            );
        };
        if let Admit::Paused(left) = runtime.breaker.admit(tokio::time::Instant::now()) {
            return rejected(RejectReason::Paused, paused(&connector.slug, left));
        }
        let (outcome, upstream_ms, output, health) = self
            .send(&session.session_id, connector, tool, arguments, record)
            .await;
        let now = tokio::time::Instant::now();
        match health {
            Health::Answered => runtime.breaker.answered(),
            Health::Failed => runtime.breaker.failed(now),
            Health::Skipped => runtime.breaker.skipped(now),
        }
        (outcome, upstream_ms, output)
    }

    /// Sends an allowed call to the service, once more if it never left
    /// (r3 §8 recovery 1), and says what that told about the service.
    async fn send(
        &self,
        session_id: &str,
        connector: &store::Connector,
        tool: &str,
        arguments: Map<String, Value>,
        record: &Record,
    ) -> (Outcome, Option<Duration>, CallOutput, Health) {
        let rejected = |reason, line: String, health| {
            (Outcome::Rejected(reason), None, refusal(&line), health)
        };
        let upstream = match self.upstream_for(session_id, connector).await {
            Ok(upstream) => upstream,
            // Not reaching the service is its failure; a locked keychain or
            // a revocation says nothing about it.
            Err((RejectReason::NotSent, line)) => {
                return rejected(RejectReason::NotSent, line, Health::Failed)
            }
            Err((reason, line)) => return rejected(reason, line, Health::Skipped),
        };
        match executions::dispatch(&self.db, &record.id).await {
            Ok(true) => {}
            Ok(false) => {
                return rejected(
                    RejectReason::NotSent,
                    unrecorded("already ended"),
                    Health::Skipped,
                )
            }
            Err(e) => return rejected(RejectReason::NotSent, unrecorded(e), Health::Skipped),
        }
        let call = UpstreamCall {
            tool: tool.into(),
            arguments,
        };
        let unknown = |cause| {
            (
                Outcome::Unknown(cause),
                refusal(&format!(
                    "This call may have run on {}. Check before trying again.",
                    connector.slug
                )),
                Health::Failed,
            )
        };
        let sent = Instant::now();
        let result = tokio::time::timeout(CALL_TIMEOUT, async {
            match upstream.call(call.clone(), &record.mark).await {
                // Nothing left the Host, so trying once more on a fresh
                // connection can't run the tool twice (r3 §8 recovery 1).
                Err(CallFailure::NotSent(e)) => {
                    self.forget(session_id, connector, &upstream).await;
                    // A sign-in that has ended isn't mended by a fresh
                    // connection: ask for a new one, don't try again.
                    if e == ConnectorError::NeedsReauth {
                        self.sign_in_ended(connector).await;
                        return Err(CallFailure::NotSent(e));
                    }
                    match self.upstream_for(session_id, connector).await {
                        Ok(fresh) => fresh.call(call, &record.mark).await,
                        Err(_) => Err(CallFailure::NotSent(e)),
                    }
                }
                other => other,
            }
        })
        .await;
        let upstream_ms = Some(sent.elapsed());
        let (outcome, output, health) = match result {
            Ok(Ok(output)) if output.is_error => (Outcome::ToolError, output, Health::Answered),
            Ok(Ok(output)) => (Outcome::Succeeded, output, Health::Answered),
            Ok(Err(CallFailure::NotSent(e))) => (
                Outcome::Rejected(RejectReason::NotSent),
                refusal(&format!(
                    "The call wasn't sent: {}",
                    self.redacted(connector, &e.to_string()).await
                )),
                Health::Failed,
            ),
            Ok(Err(CallFailure::Rejected { message, .. })) => (
                Outcome::Failed,
                refusal(&format!(
                    "{} refused the call: {}",
                    connector.slug,
                    self.redacted(connector, &message).await
                )),
                Health::Answered,
            ),
            Ok(Err(CallFailure::OutcomeUnknown(cause))) => unknown(cause),
            Err(_) if record.mark.dispatched() => unknown(UnknownCause::Timeout),
            Err(_) => (
                Outcome::CancelledBeforeDispatch,
                refusal("The service didn't answer in time; nothing was sent."),
                Health::Failed,
            ),
        };
        (outcome, upstream_ms, output, health)
    }

    /// Whether the call may run (r3 §5.1), asking the user if policy says
    /// to. Returns who let it run.
    async fn permit(
        &self,
        session: &CallSession,
        connector: &store::Connector,
        tool: &ToolDefinition,
        arguments: &Map<String, Value>,
        record: &Record,
    ) -> Result<String, Refusal> {
        let hash = tool.hash();
        let first_seen = store::first_seen(&self.db, &connector.id, &tool.name)
            .await
            .map_err(store_failed)?;
        let grant = grants::grant_for(
            &self.db,
            &connector.id,
            session.workspace_id.as_deref(),
            &session.agent,
        )
        .await
        .map_err(store_failed)?;
        let allowed = self
            .asking
            .session_allowed(&session.session_id, &connector.id, &tool.name);
        let decision = policy::decide(Facts {
            connector_active: true,
            engine_session: session.engine,
            tool: first_seen.map(|first_seen_at| ToolState {
                name: &tool.name,
                hash: &hash,
                first_seen_at,
            }),
            grant: grant.as_ref(),
            session_allowed: allowed.as_deref(),
        });
        match decision {
            Decision::Allow(AllowedBy::ToolRow) => Ok("policy".into()),
            Decision::Allow(AllowedBy::Session) => Ok("session_grant".into()),
            Decision::Deny(reason) => {
                let _ = executions::decided(&self.db, &record.id, "policy").await;
                let rejected = match reason {
                    DenyReason::Unavailable => RejectReason::Unavailable,
                    DenyReason::NotExposed => RejectReason::NotExposed,
                    _ => RejectReason::Denied,
                };
                Err((Outcome::Rejected(rejected), reason.line().into()))
            }
            Decision::Ask(_) => {
                let grant = grant.expect("asking needs a grant");
                let asked = Instant::now();
                let answer = self
                    .ask(
                        session, connector, tool, &hash, grant.id, arguments, &record.id,
                    )
                    .await;
                record.waited(asked.elapsed());
                answer
            }
        }
    }

    /// At boot, before any call: ends the calls the last Host left open,
    /// and leaves none of its approvals usable.
    pub async fn end_unfinished_calls(&self) {
        if let Err(e) = crate::connectors::approvals::sweep(&self.db, chrono::Utc::now()).await {
            tracing::warn!("[connectors] couldn't end unfinished approvals: {e}");
        }
        match executions::sweep(&self.db).await {
            Ok(0) => {}
            Ok(n) => tracing::info!("[connectors] ended {n} calls the last Host left open"),
            Err(e) => tracing::warn!("[connectors] couldn't end unfinished calls: {e}"),
        }
    }

    /// The upstream a call from `session_id` goes to: the connector's shared
    /// one, or for a local server with a child per session, that session's.
    async fn upstream_for(
        &self,
        session_id: &str,
        connector: &store::Connector,
    ) -> Result<std::sync::Arc<dyn Upstream>, (RejectReason, String)> {
        match self.pool(connector).await {
            Ok(Pool::Shared) => self.shared_upstream(connector).await,
            Ok(Pool::PerSession) => self.session_upstream(session_id, connector).await,
            Err(e) => Err((RejectReason::Unavailable, internal(e))),
        }
    }

    /// Closes `failed`, an upstream that never took a call, so the next use
    /// opens a fresh one.
    async fn forget(
        &self,
        session_id: &str,
        connector: &store::Connector,
        failed: &std::sync::Arc<dyn Upstream>,
    ) {
        let runtime = self.runtime(&connector.id);
        if matches!(self.pool(connector).await, Ok(Pool::PerSession)) {
            if runtime.forget_session(session_id, failed).await {
                self.wipe_session_files(&connector.id, session_id).await;
            }
        } else {
            runtime.forget(failed).await;
        }
    }

    /// A local server's child for `session_id`, started on its first call.
    /// The child's own listing is compared with the connector's tools like
    /// any upstream's: if it differs, they are recorded and this call isn't
    /// sent, since what was approved may not be what would run.
    async fn session_upstream(
        &self,
        session_id: &str,
        connector: &store::Connector,
    ) -> Result<std::sync::Arc<dyn Upstream>, (RejectReason, String)> {
        let runtime = self.runtime(&connector.id);
        if runtime.is_blocked() {
            return Err(revoked(connector));
        }
        let slot = runtime.session_slot(session_id);
        let mut held = slot.upstream.lock().await;
        slot.touch();
        if let Some(upstream) = held.as_ref() {
            return Ok(upstream.clone());
        }
        let upstream = match self.open(connector, Some(session_id)).await {
            Ok(opened) => opened.upstream,
            Err(e) => {
                drop(held);
                self.wipe_session_files(&connector.id, session_id).await;
                return Err(self.not_opened(connector, e).await);
            }
        };
        // Kept for the next call when the only thing wrong is the tool list.
        let mut keep = false;
        let failure = if runtime.is_blocked() {
            Some(revoked(connector))
        } else {
            match super::timeout(upstream.list_tools()).await {
                Err(e) => Some((
                    RejectReason::NotSent,
                    format!(
                        "Couldn't reach the service: {}",
                        self.redacted(connector, &e.to_string()).await
                    ),
                )),
                Ok(listing) => {
                    match store::save_tool_snapshot(&self.db, &connector.id, &listing.tools).await {
                        Ok(changes) if changes.is_empty() => None,
                        Ok(_) => {
                            runtime.changed();
                            keep = true;
                            Some((
                                RejectReason::Unavailable,
                                format!(
                                    "The {} connector's tools changed; nothing was sent.",
                                    connector.slug
                                ),
                            ))
                        }
                        Err(e) => Some((RejectReason::Unavailable, internal(e))),
                    }
                }
            }
        };
        match failure {
            None => {
                *held = Some(upstream.clone());
                Ok(upstream)
            }
            // The next call finds the new list approved or not, and goes
            // from there.
            Some(failure) if keep => {
                *held = Some(upstream);
                Err(failure)
            }
            Some(failure) => {
                drop(held);
                let _ = upstream
                    .shutdown(crate::connectors::upstream::ShutdownReason::Revoked)
                    .await;
                self.wipe_session_files(&connector.id, session_id).await;
                Err(failure)
            }
        }
    }

    /// The connector's shared upstream, opened on first use (after a Host
    /// restart the connector is active but nothing is open yet).
    async fn shared_upstream(
        &self,
        connector: &store::Connector,
    ) -> Result<std::sync::Arc<dyn Upstream>, (RejectReason, String)> {
        let runtime = self.runtime(&connector.id);
        let mut shared = runtime.shared.lock().await;
        if let Some(upstream) = shared.as_ref() {
            return Ok(upstream.clone());
        }
        let upstream = match self.open(connector, None).await {
            Ok(opened) => opened.upstream,
            Err(e) => return Err(self.not_opened(connector, e).await),
        };
        if runtime.is_blocked() {
            let _ = upstream
                .shutdown(crate::connectors::upstream::ShutdownReason::Revoked)
                .await;
            return Err(revoked(connector));
        }
        *shared = Some(upstream.clone());
        drop(shared);
        self.follow(&connector.id, &upstream);
        Ok(upstream)
    }

    /// Why no upstream could be opened for a call, as the agent is told.
    async fn not_opened(
        &self,
        connector: &store::Connector,
        error: ValidateError,
    ) -> (RejectReason, String) {
        match error {
            ValidateError::Failed(message) => (
                RejectReason::NotSent,
                format!("Couldn't reach the service: {message}"),
            ),
            ValidateError::Credential(CredentialError::StoreUnavailable(cause)) => {
                tracing::warn!("[connectors] credential store unavailable: {cause}");
                (RejectReason::Unavailable, KEYCHAIN_LOCKED.into())
            }
            ValidateError::Credential(CredentialError::NeedsReauth) => {
                self.sign_in_ended(connector).await;
                (
                    RejectReason::Unavailable,
                    format!(
                        "The {} connector needs to be signed in again, which only the person can do.",
                        connector.slug
                    ),
                )
            }
            ValidateError::SignInRequired => {
                if let Err(e) = self.wants_sign_in(connector).await {
                    tracing::warn!(
                        "[connectors] couldn't record {}'s sign-in: {e}",
                        connector.id
                    );
                }
                (
                    RejectReason::Unavailable,
                    format!(
                        "The {} connector's service needs a sign-in, which only the person can do.",
                        connector.slug
                    ),
                )
            }
            // The person has something to set up first: that says nothing
            // about the service, so it isn't counted against it.
            ValidateError::Local { message, .. } => (
                RejectReason::Unavailable,
                format!("The {} connector can't start: {message}", connector.slug),
            ),
            other => (
                RejectReason::Unavailable,
                format!("The connector can't be used: {other}"),
            ),
        }
    }

    /// The connector's sign-in has ended: it waits for a new one, and the
    /// person is told.
    async fn sign_in_ended(&self, connector: &store::Connector) {
        if let Err(e) = self.refused(connector).await {
            tracing::warn!(
                "[connectors] couldn't record {}'s sign-in end: {e}",
                connector.id
            );
        }
    }

    async fn redacted(&self, connector: &store::Connector, text: &str) -> String {
        // Without the auth there is no secret to look for; say nothing.
        self.redact(connector, text)
            .await
            .unwrap_or_else(|_| "the service's answer can't be shown".into())
    }
}

fn revoked(connector: &store::Connector) -> (RejectReason, String) {
    (
        RejectReason::Unavailable,
        format!("The {} connector was revoked.", connector.slug),
    )
}

/// A refusal the agent reads as a failed tool call.
fn refusal(line: &str) -> CallOutput {
    CallOutput {
        content: vec![json!({ "type": "text", "text": line })],
        structured_content: None,
        is_error: true,
    }
}

/// The first text block of `output`, for the record.
fn first_text(output: &CallOutput) -> String {
    output
        .content
        .iter()
        .find_map(|block| block.get("text").and_then(Value::as_str))
        .unwrap_or_default()
        .to_string()
}

/// A call's record while it runs. Dropped before it ends (the proxy hung
/// up, or the Host is stopping the task), it ends the record itself: a call
/// on its way may have run.
struct Record {
    db: DatabaseConnection,
    events: broadcast::Sender<Execution>,
    id: String,
    started: Instant,
    /// Time spent asking the user: not overhead (r3 §8.1).
    waited: Mutex<Duration>,
    mark: DispatchMark,
    ended: AtomicBool,
}

impl Record {
    fn new(
        db: DatabaseConnection,
        events: broadcast::Sender<Execution>,
        id: String,
        started: Instant,
    ) -> Self {
        Self {
            db,
            events,
            id,
            started,
            waited: Mutex::default(),
            mark: DispatchMark::default(),
            ended: AtomicBool::new(false),
        }
    }

    fn waited(&self, wait: Duration) {
        *self.waited.lock().unwrap() += wait;
    }

    async fn end(&self, outcome: Outcome, detail: Option<&str>, upstream: Option<Duration>) {
        let total = self.started.elapsed();
        let waited = *self.waited.lock().unwrap();
        let timings = Timings {
            upstream_ms: upstream.map(millis),
            overhead_ms: Some(millis(
                total
                    .saturating_sub(upstream.unwrap_or_default())
                    .saturating_sub(waited),
            )),
        };
        let result = executions::finish(&self.db, &self.id, outcome, detail, timings).await;
        // Only now: dropped during the write, the record still ends itself,
        // and a record that already ended keeps its outcome.
        self.ended.store(true, Ordering::SeqCst);
        ended(&self.events, &self.id, result);
    }
}

impl Drop for Record {
    fn drop(&mut self) {
        if self.ended.load(Ordering::SeqCst) {
            return;
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let (outcome, detail) = if self.mark.dispatched() {
            (
                Outcome::Unknown(UnknownCause::CancelledAfterDispatch),
                "The agent stopped waiting; the call may have run.",
            )
        } else {
            (
                Outcome::CancelledBeforeDispatch,
                "The agent stopped waiting before the call was sent.",
            )
        };
        let (db, events, id) = (
            self.db.clone(),
            self.events.clone(),
            std::mem::take(&mut self.id),
        );
        handle.spawn(async move {
            let result =
                executions::finish(&db, &id, outcome, Some(detail), Timings::default()).await;
            ended(&events, &id, result);
        });
    }
}

/// Tells listeners how call `id` ended.
fn ended(
    events: &broadcast::Sender<Execution>,
    id: &str,
    result: Result<Option<Execution>, ExecutionError>,
) {
    match result {
        Ok(Some(execution)) => {
            let _ = events.send(execution);
        }
        Ok(None) => {}
        Err(e) => tracing::warn!("[connectors] couldn't record the end of call {id}: {e}"),
    }
}

fn millis(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

fn unrecorded(e: impl std::fmt::Display) -> String {
    tracing::warn!("[connectors] gateway: couldn't record a call: {e}");
    "Zwiim couldn't record this call; nothing was sent.".into()
}

fn gone() -> String {
    "This connector no longer exists.".into()
}

fn internal(e: impl std::fmt::Display) -> String {
    tracing::warn!("[connectors] gateway: {e}");
    "Zwiim couldn't read this connector; nothing was sent.".into()
}

#[cfg(test)]
mod tests;
