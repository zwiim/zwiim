//! The gateway against the fake MCP server over real HTTP.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use serde_json::{json, Map, Value};

use super::super::tests::oauth::signed_in;
use super::super::tests::{service, setup, setup_with, Setup};
use super::super::{
    AnswerError, ApprovalAnswer, ApprovalCard, ApprovalCards, CallSession, Connectors, McpFactory,
    NoCards, OpenScope, UpstreamFactory,
};

use crate::connectors::approvals::{self, ApprovalStatus};
use crate::connectors::credentials::{self, CredentialSource};
use crate::connectors::definition::{ConnectorDefinition, UserAuth};
use crate::connectors::egress::{EgressGuard, EgressHttpClient, EndpointRule, SystemResolver};
use crate::connectors::executions::{executions, Execution, ExecutionState};
use crate::connectors::fake_mcp::{tool, CallBehaviour, Era, FakeMcp};
use crate::connectors::grants::{self, Fallback, Scope, ToolPolicy};
use crate::connectors::mcp::MCP_APP_MIME;
use crate::connectors::oauth::{
    self,
    support::{rig, Rig},
};
use crate::connectors::store;
use crate::connectors::ui;
use crate::connectors::upstream::{
    CallFailure, CallOutput, ConnectorError, DispatchMark, ShutdownReason, ToolListing, Upstream,
    UpstreamCall,
};
use crate::db::test_helpers::{seed_conversation, seed_folder};
use crate::models::agent::AgentType;

/// A session in no workspace, run by Codex, that no one can answer for.
fn anyone() -> CallSession {
    session(Arc::new(NoCards))
}

fn session(cards: Arc<dyn ApprovalCards>) -> CallSession {
    CallSession {
        session_id: "s1".into(),
        conversation_id: None,
        workspace_id: None,
        agent: "codex".into(),
        engine: false,
        cards,
    }
}

/// Every session may use the connector; tools with no row ask.
async fn granted(setup: &Setup) -> i32 {
    grants::set_grant(
        &setup.db.conn,
        &setup.connector,
        Scope::default(),
        Fallback::Ask,
        Fallback::Ask,
    )
    .await
    .unwrap()
    .id
}

/// Cards as a client would see them. `on_clear` runs as a card comes down,
/// after its answer and before the call goes on.
#[derive(Default)]
struct Cards {
    shown: Mutex<Vec<ApprovalCard>>,
    cleared: Mutex<Vec<String>>,
    on_clear: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

#[async_trait]
impl ApprovalCards for Cards {
    async fn show(&self, card: ApprovalCard) -> bool {
        self.shown.lock().unwrap().push(card);
        true
    }

    async fn clear(&self, approval_id: &str) {
        self.cleared.lock().unwrap().push(approval_id.into());
        let hook = self.on_clear.lock().unwrap().take();
        if let Some(hook) = hook {
            let _ = hook.send(());
            // Let the hook's side finish before the call goes on.
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

impl Cards {
    /// The `n`th card shown, once it is.
    async fn nth(&self, n: usize) -> ApprovalCard {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(card) = self.shown.lock().unwrap().get(n).cloned() {
                    return card;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("a card was shown")
    }

    fn count(&self) -> usize {
        self.shown.lock().unwrap().len()
    }
}

fn args(text: &str) -> Map<String, Value> {
    json!({ "text": text }).as_object().unwrap().clone()
}

fn text(output: &CallOutput) -> &str {
    output.content[0]["text"].as_str().unwrap()
}

fn calls(fake: &FakeMcp) -> usize {
    fake.received_methods()
        .iter()
        .filter(|m| *m == "tools/call")
        .count()
}

/// The connector's call records, oldest first.
async fn records(setup: &Setup) -> Vec<Execution> {
    let mut all = executions(&setup.db.conn, &setup.connector, 100, None)
        .await
        .unwrap();
    all.reverse();
    all
}

/// The state and reason of each record, oldest first.
async fn outcomes(setup: &Setup) -> Vec<(ExecutionState, Option<String>)> {
    records(setup)
        .await
        .into_iter()
        .map(|e| (e.state, e.reason))
        .collect()
}

/// A validated connector whose every tool every session may run.
async fn active(fake: &FakeMcp) -> Setup {
    let setup = asking(fake).await;
    let grant = granted(&setup).await;
    grants::allow_all(&setup.db.conn, grant).await.unwrap();
    setup
}

/// A validated connector, with no grant yet.
async fn asking(fake: &FakeMcp) -> Setup {
    let setup = setup(fake).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    setup
}

#[tokio::test]
async fn an_active_connector_shows_its_tools_and_runs_calls() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = active(&fake).await;
    let id = &setup.connector;
    let (_, tools) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
    assert_eq!(tools[0].name, "echo");

    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert!(!output.is_error);
    assert_eq!(text(&output), "hi");
    let sent = fake.received().pop().unwrap();
    assert_eq!(sent.header("authorization"), Some("Bearer k3y"));

    let [record] = &records(&setup).await[..] else {
        panic!("one record per call");
    };
    assert_eq!(record.state, ExecutionState::Succeeded);
    assert_eq!(record.tool_name, "echo");
    assert_eq!(record.schema_hash.as_ref(), Some(&tools[0].hash()));
    assert_eq!(record.arg_keys, ["text"]);
    assert!(record.dispatched_at.is_some() && record.finished_at.is_some());
    assert!(record.upstream_ms.is_some() && record.overhead_ms.is_some());
    assert!(record.detail.is_none());
}

#[tokio::test]
async fn a_tool_only_its_app_may_call_is_hidden_from_agents() {
    let fake = FakeMcp::new(Era::Modern);
    let mut save = tool("save_scene", "Saves the drawing");
    save["_meta"] = json!({ "ui": { "resourceUri": "ui://draw/app", "visibility": ["app"] } });
    let mut draw = tool("draw", "Draws a diagram");
    draw["_meta"] = json!({ "ui": { "resourceUri": "ui://draw/app" } });
    fake.set_tools(vec![save, draw]);
    let setup = active(&fake).await;
    let id = &setup.connector;
    let (_, tools) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
    let names: Vec<_> = tools.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, ["draw"]);

    let output = setup
        .connectors
        .call(&anyone(), id, "save_scene", args(""))
        .await;
    assert!(output.is_error);
    assert!(
        text(&output).contains("nothing was sent"),
        "{}",
        text(&output)
    );
    assert_eq!(calls(&fake), 0);
    let [record] = &records(&setup).await[..] else {
        panic!("one record per call");
    };
    assert_eq!(record.reason.as_deref(), Some("not_exposed"));
}

const APP_URI: &str = "ui://draw/app";
const APP_HTML: &str = "<html><body>draw</body></html>";

/// A connector whose `draw` tool has an MCP App, and a conversation to show
/// it in.
async fn drawing(fake: &FakeMcp) -> (Setup, CallSession) {
    let mut draw = tool("draw", "Draws a diagram");
    draw["_meta"] = json!({ "ui": { "resourceUri": APP_URI } });
    fake.set_tools(vec![draw]);
    let setup = active(fake).await;
    let folder = seed_folder(&setup.db, "/tmp/draw").await;
    let conversation = seed_conversation(&setup.db, folder, AgentType::ClaudeCode).await;
    let mut session = anyone();
    session.conversation_id = Some(conversation);
    (setup, session)
}

#[tokio::test]
async fn an_app_shown_by_a_call_is_kept_for_its_chat() {
    let fake = FakeMcp::new(Era::Modern);
    fake.set_resource(APP_URI, MCP_APP_MIME, APP_HTML);
    let (setup, session) = drawing(&fake).await;
    let mut shown = setup.connectors.subscribe_apps();

    let output = setup
        .connectors
        .call(&session, &setup.connector, "draw", args("a box"))
        .await;
    assert!(!output.is_error);
    assert_eq!(text(&output), "a box");
    setup.connectors.apps_settled().await;

    let app = shown.try_recv().expect("the app was shown");
    assert_eq!(Some(app.conversation_id), session.conversation_id);
    assert_eq!(app.card.tool_name, "draw");
    let opened = ui::open(&setup.db.conn, &app.card.id)
        .await
        .unwrap()
        .expect("kept");
    assert_eq!(opened.html, APP_HTML);
    assert_eq!(opened.input, json!({ "text": "a box" }));
    assert_eq!(opened.result["content"][0]["text"], "a box");
    let [record] = &records(&setup).await[..] else {
        panic!("one record per call");
    };
    assert_eq!(record.state, ExecutionState::Succeeded);
}

#[tokio::test]
async fn an_app_whose_page_cant_be_used_is_not_kept() {
    let too_large = "x".repeat(ui::MAX_BYTES + 1);
    let pages: [Option<(&str, &str)>; 3] = [
        None,
        Some(("text/html", APP_HTML)),
        Some((MCP_APP_MIME, &too_large)),
    ];
    for page in pages {
        let fake = FakeMcp::new(Era::Modern);
        if let Some((mime, html)) = page {
            fake.set_resource(APP_URI, mime, html);
        }
        let (setup, session) = drawing(&fake).await;
        let mut shown = setup.connectors.subscribe_apps();
        let output = setup
            .connectors
            .call(&session, &setup.connector, "draw", args("a box"))
            .await;
        assert!(!output.is_error, "{page:?}");
        assert_eq!(text(&output), "a box");
        setup.connectors.apps_settled().await;
        assert!(shown.try_recv().is_err(), "{page:?}");
        let conversation = session.conversation_id.unwrap();
        assert!(ui::cards(&setup.db.conn, conversation)
            .await
            .unwrap()
            .is_empty());
    }
}

#[tokio::test]
async fn an_app_is_kept_only_for_a_successful_call_in_a_chat() {
    let fake = FakeMcp::new(Era::Modern);
    fake.set_resource(APP_URI, MCP_APP_MIME, APP_HTML);
    let (setup, session) = drawing(&fake).await;
    let mut shown = setup.connectors.subscribe_apps();

    // Outside a conversation: nowhere to show it.
    let output = setup
        .connectors
        .call(&anyone(), &setup.connector, "draw", args("a box"))
        .await;
    assert!(!output.is_error);
    // The tool failed: nothing to show.
    fake.on_call("draw", CallBehaviour::ToolError("no canvas".into()));
    let output = setup
        .connectors
        .call(&session, &setup.connector, "draw", args("a box"))
        .await;
    assert!(output.is_error);
    setup.connectors.apps_settled().await;

    assert!(shown.try_recv().is_err());
    assert!(!fake
        .received_methods()
        .contains(&"resources/read".to_string()));
}

/// A drawing connector whose app saves through an app-only tool, and has a
/// tool only agents may call.
async fn drawing_with_app_tools(fake: &FakeMcp) -> (Setup, CallSession) {
    let ui =
        |visibility: Value| json!({ "ui": { "resourceUri": APP_URI, "visibility": visibility } });
    let mut draw = tool("draw", "Draws a diagram");
    draw["_meta"] = json!({ "ui": { "resourceUri": APP_URI } });
    let mut save = tool("save_scene", "Saves the drawing");
    save["_meta"] = ui(json!(["app"]));
    let mut plan = tool("plan", "Plans a diagram");
    plan["_meta"] = ui(json!(["model"]));
    fake.set_tools(vec![draw, save, plan]);
    let setup = active(fake).await;
    let folder = seed_folder(&setup.db, "/tmp/draw").await;
    let conversation = seed_conversation(&setup.db, folder, AgentType::ClaudeCode).await;
    let mut session = anyone();
    session.conversation_id = Some(conversation);
    (setup, session)
}

#[tokio::test]
async fn an_app_calls_the_tools_shared_with_it_and_shows_no_new_app() {
    let fake = FakeMcp::new(Era::Modern);
    fake.set_resource(APP_URI, MCP_APP_MIME, APP_HTML);
    let (setup, session) = drawing_with_app_tools(&fake).await;
    let mut shown = setup.connectors.subscribe_apps();
    let id = &setup.connector;

    for tool in ["save_scene", "draw"] {
        let output = setup
            .connectors
            .call_from_app(&session, id, tool, args("a box"))
            .await;
        assert!(!output.is_error, "{tool}: {}", text(&output));
        assert_eq!(text(&output), "a box");
    }
    let output = setup
        .connectors
        .call_from_app(&session, id, "plan", args("a box"))
        .await;
    assert!(output.is_error);
    assert!(
        text(&output).contains("nothing was sent"),
        "{}",
        text(&output)
    );
    setup.connectors.apps_settled().await;

    // An app's own calls draw in that app: none is kept as a new one.
    assert!(shown.try_recv().is_err());
    assert_eq!(calls(&fake), 2);
    let reasons: Vec<_> = records(&setup)
        .await
        .iter()
        .map(|r| r.reason.clone())
        .collect();
    assert_eq!(reasons.iter().filter(|r| r.is_none()).count(), 2);
    assert!(reasons.contains(&Some("not_exposed".into())));
}

/// Sets connector tool `tool`'s switch for agents straight in the store.
async fn switch(setup: &Setup, tool: &str, on: bool) {
    use crate::db::entities::connector_tool;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    connector_tool::Entity::update_many()
        .col_expr(connector_tool::Column::Enabled, on.into())
        .filter(connector_tool::Column::ConnectorId.eq(setup.connector.as_str()))
        .filter(connector_tool::Column::Name.eq(tool))
        .exec(&setup.db.conn)
        .await
        .unwrap();
}

/// An app-only tool isn't the agents': their switch and their tool budget
/// leave it alone, so one listed off (as a new tool is) still works for its
/// app.
#[tokio::test]
async fn an_app_only_tool_ignores_the_agents_switch_and_budget() {
    let fake = FakeMcp::new(Era::Modern);
    let (setup, session) = drawing_with_app_tools(&fake).await;
    let id = &setup.connector;
    let db = &setup.db.conn;

    switch(&setup, "save_scene", true).await;
    let tools = store::listed(db, id).await.unwrap();
    let for_agents: u32 = tools
        .iter()
        .filter(|t| t.enabled && t.tool.name != "save_scene")
        .map(|t| t.estimate)
        .sum();
    assert_eq!(store::used(&tools), for_agents);
    assert!(matches!(
        store::set_tool_enabled(db, id, "save_scene", true).await,
        Err(store::StoreError::ToolNotFound(_))
    ));

    switch(&setup, "save_scene", false).await;
    let output = setup
        .connectors
        .call_from_app(&session, id, "save_scene", args("a box"))
        .await;
    assert!(!output.is_error, "{}", text(&output));
}

#[tokio::test]
async fn an_app_reads_its_connectors_resources() {
    let fake = FakeMcp::new(Era::Modern);
    fake.set_resource("ui://draw/shapes.json", "application/json", "[1,2]");
    let (setup, session) = drawing_with_app_tools(&fake).await;

    let read = setup
        .connectors
        .read_for_app(&session, &setup.connector, "ui://draw/shapes.json")
        .await
        .unwrap();
    assert_eq!(read.text, "[1,2]");
    assert_eq!(read.mime_type.as_deref(), Some("application/json"));
    assert!(setup
        .connectors
        .read_for_app(&session, &setup.connector, "ui://draw/missing")
        .await
        .is_err());
}

/// An app reads only `ui://` resources, and only where its connector may be
/// used: no file or other resource of the server, and nothing in a
/// workspace or for an agent the connector isn't allowed.
#[tokio::test]
async fn an_app_reads_only_ui_resources_where_its_connector_is_allowed() {
    let fake = FakeMcp::new(Era::Modern);
    fake.set_resource("file:///home/me/.ssh/id_rsa", "text/plain", "secret");
    fake.set_resource("ui://draw/shapes.json", "application/json", "[1,2]");
    let (setup, session) = drawing_with_app_tools(&fake).await;
    let id = &setup.connector;

    let refused = setup
        .connectors
        .read_for_app(&session, id, "file:///home/me/.ssh/id_rsa")
        .await
        .unwrap_err();
    assert!(!refused.contains("secret"), "{refused}");

    let grant = grants::grant_for(&setup.db.conn, id, None, &session.agent)
        .await
        .unwrap()
        .expect("granted");
    grants::remove_grant(&setup.db.conn, grant.id)
        .await
        .unwrap();
    assert!(setup
        .connectors
        .read_for_app(&session, id, "ui://draw/shapes.json")
        .await
        .is_err());
}

#[tokio::test]
async fn a_tool_the_snapshot_lacks_is_never_sent() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = active(&fake).await;
    let output = setup
        .connectors
        .call(&anyone(), &setup.connector, "delete_everything", args(""))
        .await;
    assert!(output.is_error);
    assert!(
        text(&output).contains("nothing was sent"),
        "{}",
        text(&output)
    );
    assert_eq!(calls(&fake), 0);
    let [record] = &records(&setup).await[..] else {
        panic!("one record per call");
    };
    assert_eq!(record.state, ExecutionState::Rejected);
    assert_eq!(record.reason.as_deref(), Some("not_exposed"));
    assert!(record.schema_hash.is_none() && record.dispatched_at.is_none());
}

#[tokio::test]
async fn a_connector_turned_off_shows_nothing_and_sends_nothing_until_on() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = active(&fake).await;
    let id = &setup.connector;
    let off = store::set_enabled(&setup.db.conn, id, false).await.unwrap();
    assert!(!off.enabled);
    assert_eq!(
        off.status,
        store::ConnectorStatus::Active,
        "it stays connected"
    );
    let (_, tools) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
    assert!(tools.is_empty());
    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert!(text(&output).contains("turned off"), "{}", text(&output));
    assert_eq!(calls(&fake), 0);
    let [record] = &records(&setup).await[..] else {
        panic!("one record per call");
    };
    assert_eq!(record.reason.as_deref(), Some("unavailable"));

    store::set_enabled(&setup.db.conn, id, true).await.unwrap();
    let (_, tools) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
    assert_eq!(tools[0].name, "echo", "its tool switches are kept");
    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert_eq!(text(&output), "hi");
    assert!(matches!(
        store::set_enabled(&setup.db.conn, "nope", false).await,
        Err(store::StoreError::ConnectorNotFound(_))
    ));
}

#[tokio::test]
async fn a_revoked_connector_shows_nothing_and_sends_nothing() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = active(&fake).await;
    let id = &setup.connector;
    let (before, _) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
    setup.connectors.revoke(id).await.unwrap();

    let (after, tools) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
    assert!(after > before, "proxies are told");
    assert!(tools.is_empty());
    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert!(text(&output).contains("revoked"), "{}", text(&output));
    assert_eq!(calls(&fake), 0);
    assert_eq!(
        outcomes(&setup).await,
        [(ExecutionState::Rejected, Some("unavailable".into()))]
    );
}

#[tokio::test]
async fn after_a_host_restart_the_first_call_connects_again() {
    let fake = FakeMcp::new(Era::DualEra);
    let setup = active(&fake).await;
    let restarted = service(&setup.db, &setup.secrets);
    let output = restarted
        .call(&anyone(), &setup.connector, "echo", args("again"))
        .await;
    assert!(!output.is_error, "{output:?}");
    assert_eq!(text(&output), "again");
}

#[tokio::test]
async fn a_locked_keychain_says_to_unlock_it_and_sends_nothing() {
    let fake = FakeMcp::new(Era::DualEra);
    let setup = active(&fake).await;
    let restarted = service(&setup.db, &setup.secrets);
    setup
        .secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let output = restarted
        .call(&anyone(), &setup.connector, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert!(text(&output).contains("Unlock it"), "{}", text(&output));
    assert_eq!(calls(&fake), 0);
    assert_eq!(
        outcomes(&setup).await,
        [(ExecutionState::Rejected, Some("unavailable".into()))]
    );
    let connector = store::connector(&setup.db.conn, &setup.connector)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(connector.status, store::ConnectorStatus::Active);

    // Unlocked again, the next call goes through.
    setup
        .secrets
        .broken
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let output = restarted
        .call(&anyone(), &setup.connector, "echo", args("hi"))
        .await;
    assert!(!output.is_error, "{output:?}");
}

/// Opens real upstreams; the first `failing` of them fail their first call
/// before it is sent, as a refused connection would, and every call fails
/// so while `down` is set.
struct Unsent {
    inner: McpFactory,
    failing: usize,
    down: Arc<AtomicBool>,
    opened: AtomicUsize,
}

impl Unsent {
    fn new(failing: usize) -> Arc<Self> {
        Arc::new(Self {
            inner: McpFactory::new(Arc::new(SystemResolver), None),
            failing,
            down: Arc::default(),
            opened: AtomicUsize::new(0),
        })
    }
}

#[async_trait]
impl UpstreamFactory for Unsent {
    async fn open(
        &self,
        connector_id: &str,
        definition: &ConnectorDefinition,
        endpoints: Vec<EndpointRule>,
        source: Arc<dyn CredentialSource>,
        scope: OpenScope,
    ) -> Result<Arc<dyn Upstream>, ConnectorError> {
        let inner = self
            .inner
            .open(connector_id, definition, endpoints, source, scope)
            .await?;
        let n = self.opened.fetch_add(1, Ordering::SeqCst);
        Ok(Arc::new(FailsFirst {
            inner,
            failed: AtomicBool::new(n >= self.failing),
            down: self.down.clone(),
        }))
    }

    fn egress(
        &self,
        endpoints: Vec<EndpointRule>,
    ) -> Result<Arc<EgressHttpClient>, ConnectorError> {
        self.inner.egress(endpoints)
    }

    fn guard(&self, endpoints: Vec<EndpointRule>) -> Arc<EgressGuard> {
        self.inner.guard(endpoints)
    }
}

struct FailsFirst {
    inner: Arc<dyn Upstream>,
    failed: AtomicBool,
    down: Arc<AtomicBool>,
}

#[async_trait]
impl Upstream for FailsFirst {
    async fn list_tools(&self) -> Result<ToolListing, ConnectorError> {
        self.inner.list_tools().await
    }

    async fn call(
        &self,
        call: UpstreamCall,
        dispatch: &DispatchMark,
    ) -> Result<CallOutput, CallFailure> {
        if !self.failed.swap(true, Ordering::SeqCst) || self.down.load(Ordering::SeqCst) {
            return Err(CallFailure::NotSent(ConnectorError::Transport(
                "connection refused".into(),
            )));
        }
        self.inner.call(call, dispatch).await
    }

    async fn probe(&self) -> Result<(), ConnectorError> {
        self.inner.probe().await
    }

    fn tool_changes(&self) -> tokio::sync::watch::Receiver<u64> {
        self.inner.tool_changes()
    }

    async fn shutdown(&self, reason: ShutdownReason) -> Result<(), ConnectorError> {
        self.inner.shutdown(reason).await
    }
}

#[tokio::test]
async fn a_call_that_was_never_sent_is_tried_once_more_on_a_fresh_connection() {
    let fake = FakeMcp::new(Era::DualEra);
    let setup = active(&fake).await;
    let factory = Unsent::new(1);
    let connectors = Connectors::new(
        setup.db.conn.clone(),
        factory.clone(),
        setup.secrets.clone(),
    );
    let output = connectors
        .call(&anyone(), &setup.connector, "echo", args("again"))
        .await;
    assert!(!output.is_error, "{output:?}");
    assert_eq!(text(&output), "again");
    assert_eq!(factory.opened.load(Ordering::SeqCst), 2);
    assert_eq!(calls(&fake), 1);
    assert_eq!(outcomes(&setup).await, [(ExecutionState::Succeeded, None)]);

    // Only once: a second failure is reported, and nothing ran.
    let fake = FakeMcp::new(Era::DualEra);
    let setup = active(&fake).await;
    let factory = Unsent::new(2);
    let connectors = Connectors::new(
        setup.db.conn.clone(),
        factory.clone(),
        setup.secrets.clone(),
    );
    let output = connectors
        .call(&anyone(), &setup.connector, "echo", args("again"))
        .await;
    assert!(output.is_error);
    assert!(
        text(&output).starts_with("The call wasn't sent"),
        "{}",
        text(&output)
    );
    assert_eq!(factory.opened.load(Ordering::SeqCst), 2);
    assert_eq!(calls(&fake), 0);
    assert_eq!(
        outcomes(&setup).await,
        [(ExecutionState::Rejected, Some("not_sent".into()))]
    );
}

#[tokio::test]
async fn a_service_failing_three_times_in_a_row_has_its_calls_paused_until_checked_again() {
    let fake = FakeMcp::new(Era::DualEra);
    let setup = active(&fake).await;
    let factory = Unsent::new(0);
    factory.down.store(true, Ordering::SeqCst);
    let connectors = Connectors::new(
        setup.db.conn.clone(),
        factory.clone(),
        setup.secrets.clone(),
    );
    for _ in 0..3 {
        let output = connectors
            .call(&anyone(), &setup.connector, "echo", args("hi"))
            .await;
        assert!(
            text(&output).starts_with("The call wasn't sent"),
            "{}",
            text(&output)
        );
    }
    let opened = factory.opened.load(Ordering::SeqCst);

    let output = connectors
        .call(&anyone(), &setup.connector, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    let line = text(&output);
    assert!(line.contains("failed 3 times in a row"), "{line}");
    assert!(
        line.contains("paused for 30 s. Nothing was sent."),
        "{line}"
    );
    assert_eq!(
        factory.opened.load(Ordering::SeqCst),
        opened,
        "nothing tried"
    );
    assert_eq!(calls(&fake), 0);
    assert_eq!(
        outcomes(&setup).await.last().unwrap(),
        &(ExecutionState::Rejected, Some("paused".into()))
    );

    // Check again: the service answers, and calls go again.
    factory.down.store(false, Ordering::SeqCst);
    connectors.validate(&setup.connector).await.unwrap();
    let output = connectors
        .call(&anyone(), &setup.connector, "echo", args("back"))
        .await;
    assert!(!output.is_error, "{output:?}");
    assert_eq!(text(&output), "back");
}

#[tokio::test]
async fn a_fifth_call_in_flight_is_refused_at_once() {
    let fake = FakeMcp::new(Era::Modern);
    fake.on_call("echo", CallBehaviour::Hang);
    let setup = Arc::new(active(&fake).await);
    let running: Vec<_> = (0..4)
        .map(|i| spawn_echo(&setup, anyone(), &format!("call {i}")))
        .collect();
    tokio::time::timeout(Duration::from_secs(5), async {
        while calls(&fake) < 4 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("four calls reached the service");

    let output = tokio::time::timeout(
        Duration::from_secs(1),
        setup
            .connectors
            .call(&anyone(), &setup.connector, "echo", args("fifth")),
    )
    .await
    .expect("refused without waiting");
    assert!(output.is_error);
    assert_eq!(
        text(&output),
        "The fake_work connector already has 4 calls running; nothing was sent."
    );
    assert_eq!(calls(&fake), 4);
    for call in running {
        call.abort();
    }
}

#[tokio::test]
async fn failures_say_whether_the_call_may_have_run() {
    let fake = FakeMcp::new(Era::Modern);
    fake.set_tools(vec![
        tool("broken", "Fails"),
        tool("refusing", "Refuses"),
        tool("dropping", "Drops"),
    ]);
    fake.on_call("broken", CallBehaviour::ToolError("no such issue".into()));
    fake.on_call(
        "refusing",
        CallBehaviour::RpcError {
            code: -32000,
            message: "bad key k3y".into(),
        },
    );
    fake.on_call("dropping", CallBehaviour::Drop);
    let setup = active(&fake).await;
    let id = &setup.connector;

    // The service ran it and says it failed: passed on as it is.
    let output = setup
        .connectors
        .call(&anyone(), id, "broken", args(""))
        .await;
    assert!(output.is_error);
    assert_eq!(text(&output), "no such issue");

    let output = setup
        .connectors
        .call(&anyone(), id, "refusing", args(""))
        .await;
    assert!(output.is_error);
    assert!(
        text(&output).contains("refused the call"),
        "{}",
        text(&output)
    );
    assert!(!text(&output).contains("k3y"), "the key is never shown");

    let output = setup
        .connectors
        .call(&anyone(), id, "dropping", args(""))
        .await;
    assert!(output.is_error);
    assert!(text(&output).contains("may have run"), "{}", text(&output));
    let dropping = fake
        .received()
        .iter()
        .filter(|r| r.method == "tools/call")
        .count();
    assert_eq!(dropping, 3, "never retried");

    assert_eq!(
        outcomes(&setup).await,
        [
            (ExecutionState::ToolError, None),
            (ExecutionState::Failed, None),
            (
                ExecutionState::OutcomeUnknown,
                Some("connection_lost".into())
            ),
        ]
    );
    let details: Vec<String> = records(&setup)
        .await
        .into_iter()
        .map(|e| e.detail.unwrap())
        .collect();
    assert_eq!(details[0], "no such issue");
    assert!(!details[1].contains("k3y"), "the key is never recorded");
    assert!(details[2].contains("may have run"));
}

#[tokio::test]
async fn a_call_dropped_midway_is_recorded_as_maybe_run() {
    let fake = FakeMcp::new(Era::Modern);
    fake.on_call("echo", CallBehaviour::Hang);
    let setup = std::sync::Arc::new(active(&fake).await);
    let call = {
        let setup = setup.clone();
        tokio::spawn(async move {
            setup
                .connectors
                .call(&anyone(), &setup.connector, "echo", args("hi"))
                .await
        })
    };
    tokio::time::timeout(Duration::from_secs(5), async {
        while calls(&fake) == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the call reached the service");
    // The proxy hanging up drops the call like this.
    call.abort();
    let _ = call.await;

    let ended = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let outcomes = outcomes(&setup).await;
            if outcomes[0].0 != ExecutionState::Dispatched {
                return outcomes;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the record was ended");
    assert_eq!(
        ended,
        [(
            ExecutionState::OutcomeUnknown,
            Some("cancelled_after_dispatch".into())
        )]
    );
}

#[tokio::test]
async fn proxies_are_told_only_when_what_agents_see_changes() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = active(&fake).await;
    let id = &setup.connector;
    let runtime = setup.connectors.runtime(id);
    let seen = runtime.revision();

    // Listing the same tools again changes nothing.
    setup.connectors.validate(id).await.unwrap();
    assert_eq!(runtime.revision(), seen);

    let waiter = {
        let runtime = runtime.clone();
        tokio::spawn(async move { runtime.changed_since(seen).await })
    };
    fake.set_tools(vec![tool("search", "Searches")]);
    setup.connectors.validate(id).await.unwrap();
    let next = tokio::time::timeout(Duration::from_secs(5), waiter)
        .await
        .unwrap()
        .unwrap();
    assert!(next > seen);
    let (revision, tools) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
    assert_eq!(revision, next);
    assert!(tools.is_empty(), "a tool the service adds starts off");
    store::set_tool_enabled(&setup.db.conn, id, "search", true)
        .await
        .unwrap();
    let (_, tools) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
    assert_eq!(tools[0].name, "search");
}

#[tokio::test]
async fn a_service_reporting_new_tools_updates_what_agents_see() {
    // Legacy HTTP servers report changes only on a GET stream, which the
    // fake doesn't offer; the legacy notification itself is covered over
    // stdio.
    for era in [Era::Modern, Era::DualEra] {
        let fake = FakeMcp::new(era);
        let setup = active(&fake).await;
        let id = &setup.connector;
        let runtime = setup.connectors.runtime(id);
        let seen = runtime.revision();
        fake.set_tools(vec![tool("search", "Searches")]);
        let next = tokio::time::timeout(Duration::from_secs(5), runtime.changed_since(seen))
            .await
            .unwrap_or_else(|_| panic!("{era:?}: the change was never followed"));
        assert!(next > seen);
        store::set_tool_enabled(&setup.db.conn, id, "search", true)
            .await
            .unwrap();
        let (_, tools) = setup.connectors.exposed_tools(&anyone(), id).await.unwrap();
        assert_eq!(tools[0].name, "search", "{era:?}");
    }
}

#[tokio::test]
async fn a_revoked_connector_stops_following_its_service() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = active(&fake).await;
    let id = &setup.connector;
    setup.connectors.revoke(id).await.unwrap();
    let lists = |fake: &FakeMcp| {
        fake.received_methods()
            .iter()
            .filter(|m| *m == "tools/list")
            .count()
    };
    let before = lists(&fake);
    fake.set_tools(vec![tool("search", "Searches")]);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(lists(&fake), before, "nothing listed after revocation");
}

// ── policy and approvals ──────────────────────────────────────────────────

/// Runs `echo` on a task, as a proxy would, for `session`.
fn spawn_echo(
    setup: &Arc<Setup>,
    session: CallSession,
    text: &str,
) -> tokio::task::JoinHandle<CallOutput> {
    let (setup, text) = (setup.clone(), text.to_string());
    tokio::spawn(async move {
        setup
            .connectors
            .call(&session, &setup.connector, "echo", args(&text))
            .await
    })
}

async fn finished(call: tokio::task::JoinHandle<CallOutput>) -> CallOutput {
    tokio::time::timeout(Duration::from_secs(5), call)
        .await
        .expect("the call ended")
        .unwrap()
}

async fn answer(
    setup: &Setup,
    card: &ApprovalCard,
    answer: ApprovalAnswer,
) -> Result<(), AnswerError> {
    setup
        .connectors
        .answer_approval("s1", &card.approval_id, &card.binding_hash, answer, "host")
        .await
}

#[tokio::test]
async fn without_a_grant_nothing_is_sent() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = asking(&fake).await;
    let output = setup
        .connectors
        .call(&anyone(), &setup.connector, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert!(text(&output).contains("isn't allowed"), "{}", text(&output));

    let mut engine = anyone();
    engine.engine = true;
    granted(&setup).await;
    let output = setup
        .connectors
        .call(&engine, &setup.connector, "echo", args("hi"))
        .await;
    assert!(
        text(&output).contains("Automation sessions"),
        "{}",
        text(&output)
    );
    assert_eq!(calls(&fake), 0);
    let records = records(&setup).await;
    assert!(records
        .iter()
        .all(|r| r.state == ExecutionState::Rejected && r.reason.as_deref() == Some("denied")));
    assert!(records
        .iter()
        .all(|r| r.decided_by.as_deref() == Some("policy")));
}

#[tokio::test]
async fn a_tool_that_asks_runs_once_the_user_says_yes() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    granted(&setup).await;
    let cards = Arc::new(Cards::default());

    let call = spawn_echo(&setup, session(cards.clone()), "secret k3y here");
    let card = cards.nth(0).await;
    assert_eq!((card.tool.as_str(), card.label.as_str()), ("echo", "Work"));
    assert!(card.preview.contains("secret") && !card.preview.contains("k3y"));
    assert_eq!(calls(&fake), 0, "nothing is sent while it asks");
    let waiting = records(&setup).await;
    assert_eq!(waiting[0].state, ExecutionState::AwaitingApproval);

    answer(&setup, &card, ApprovalAnswer::Once).await.unwrap();
    let output = finished(call).await;
    assert!(!output.is_error, "{output:?}");
    assert_eq!(calls(&fake), 1);
    assert_eq!(
        cards.cleared.lock().unwrap()[..],
        [card.approval_id.as_str()]
    );
    let record = &records(&setup).await[0];
    assert_eq!(record.state, ExecutionState::Succeeded);
    assert_eq!(record.decided_by.as_deref(), Some("host"));
    let used = approvals::approval(&setup.db.conn, &card.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(used.status, ApprovalStatus::Consumed);
    assert!(matches!(
        answer(&setup, &card, ApprovalAnswer::Once).await,
        Err(AnswerError::AlreadyResolved { .. })
    ));

    // Once is once: the next call asks again.
    let again = spawn_echo(&setup, session(cards.clone()), "again");
    let second = cards.nth(1).await;
    assert_ne!(second.approval_id, card.approval_id);
    answer(&setup, &second, ApprovalAnswer::Deny).await.unwrap();
    let output = finished(again).await;
    assert!(text(&output).contains("denied"), "{}", text(&output));
    assert_eq!(calls(&fake), 1);
    let record = &records(&setup).await[1];
    assert_eq!(record.state, ExecutionState::ApprovalDenied);
}

#[tokio::test]
async fn time_spent_asking_is_not_overhead() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    granted(&setup).await;
    let cards = Arc::new(Cards::default());

    let call = spawn_echo(&setup, session(cards.clone()), "hi");
    let card = cards.nth(0).await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    answer(&setup, &card, ApprovalAnswer::Once).await.unwrap();
    assert!(!finished(call).await.is_error);
    // r3 §8.1: the wait for the user's answer is in neither number.
    let record = &records(&setup).await[0];
    assert!(
        record.overhead_ms.unwrap() < 1000,
        "overhead {:?}",
        record.overhead_ms
    );
}

#[tokio::test]
async fn an_answer_must_name_its_call_and_session() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    granted(&setup).await;
    let cards = Arc::new(Cards::default());
    let call = spawn_echo(&setup, session(cards.clone()), "hi");
    let card = cards.nth(0).await;

    let wrong = setup
        .connectors
        .answer_approval(
            "s1",
            &card.approval_id,
            "sha256:other",
            ApprovalAnswer::Once,
            "host",
        )
        .await;
    assert!(matches!(wrong, Err(AnswerError::Mismatch)));
    let elsewhere = setup
        .connectors
        .answer_approval(
            "s2",
            &card.approval_id,
            &card.binding_hash,
            ApprovalAnswer::Once,
            "host",
        )
        .await;
    assert!(matches!(elsewhere, Err(AnswerError::NotFound)));
    assert_eq!(calls(&fake), 0);

    answer(&setup, &card, ApprovalAnswer::Deny).await.unwrap();
    finished(call).await;
}

#[tokio::test]
async fn a_session_allow_lasts_until_the_session_ends() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    granted(&setup).await;
    let cards = Arc::new(Cards::default());

    let call = spawn_echo(&setup, session(cards.clone()), "one");
    answer(&setup, &cards.nth(0).await, ApprovalAnswer::Session)
        .await
        .unwrap();
    assert!(!finished(call).await.is_error);
    let output = finished(spawn_echo(&setup, session(cards.clone()), "two")).await;
    assert!(!output.is_error);
    assert_eq!(cards.count(), 1, "allowed for the session: no card");
    assert_eq!(
        records(&setup).await[1].decided_by.as_deref(),
        Some("session_grant")
    );

    setup.connectors.end_session("s1").await;
    let call = spawn_echo(&setup, session(cards.clone()), "three");
    answer(&setup, &cards.nth(1).await, ApprovalAnswer::Deny)
        .await
        .unwrap();
    assert!(finished(call).await.is_error);
}

#[tokio::test]
async fn always_and_always_deny_become_rules() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    let grant = granted(&setup).await;
    let cards = Arc::new(Cards::default());

    let call = spawn_echo(&setup, session(cards.clone()), "one");
    answer(&setup, &cards.nth(0).await, ApprovalAnswer::Always)
        .await
        .unwrap();
    assert!(!finished(call).await.is_error);
    let rules = grants::grant(&setup.db.conn, grant).await.unwrap().unwrap();
    assert_eq!(rules.row("echo").unwrap().policy, ToolPolicy::Allow);
    assert!(
        !finished(spawn_echo(&setup, session(cards.clone()), "two"))
            .await
            .is_error
    );
    assert_eq!(cards.count(), 1, "allowed from now on");

    grants::set_tool_policy(&setup.db.conn, grant, "echo", None)
        .await
        .unwrap();
    let call = spawn_echo(&setup, session(cards.clone()), "three");
    answer(&setup, &cards.nth(1).await, ApprovalAnswer::AlwaysDeny)
        .await
        .unwrap();
    assert!(finished(call).await.is_error);
    let output = finished(spawn_echo(&setup, session(cards.clone()), "four")).await;
    assert!(output.is_error);
    assert_eq!(cards.count(), 2, "denied from now on");
    assert_eq!(calls(&fake), 2);
}

#[tokio::test]
async fn a_tool_that_changed_after_approval_is_not_sent() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    granted(&setup).await;
    let cards = Arc::new(Cards::default());
    let (hook, changed) = tokio::sync::oneshot::channel();
    *cards.on_clear.lock().unwrap() = Some(hook);
    let call = spawn_echo(&setup, session(cards.clone()), "hi");
    let card = cards.nth(0).await;

    let changer = {
        let setup = setup.clone();
        tokio::spawn(async move {
            changed.await.unwrap();
            fake_change(&setup).await;
        })
    };
    answer(&setup, &card, ApprovalAnswer::Once).await.unwrap();
    let output = finished(call).await;
    changer.await.unwrap();
    assert!(text(&output).contains("changed"), "{}", text(&output));
    let voided = approvals::approval(&setup.db.conn, &card.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(voided.status, ApprovalStatus::Void);
    let record = &records(&setup).await[0];
    assert_eq!(record.state, ExecutionState::ApprovalVoid);
    assert_eq!(record.reason.as_deref(), Some("tool_changed"));
}

/// The service now lists `echo` differently.
async fn fake_change(setup: &Setup) {
    let changed = crate::connectors::upstream::ToolDefinition {
        name: "echo".into(),
        title: None,
        description: Some("Echoes, now differently".into()),
        input_schema: json!({ "type": "object" }),
        output_schema: None,
        annotations: None,
        ui: None,
    };
    crate::connectors::store::save_tool_snapshot(&setup.db.conn, &setup.connector, &[changed])
        .await
        .unwrap();
}

#[tokio::test]
async fn revoking_ends_what_waits_for_an_answer() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    granted(&setup).await;
    let cards = Arc::new(Cards::default());
    let call = spawn_echo(&setup, session(cards.clone()), "hi");
    let card = cards.nth(0).await;

    setup.connectors.revoke(&setup.connector).await.unwrap();
    let output = finished(call).await;
    assert!(text(&output).contains("revoked"), "{}", text(&output));
    assert_eq!(
        cards.cleared.lock().unwrap()[..],
        [card.approval_id.as_str()]
    );
    let ended = approvals::approval(&setup.db.conn, &card.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ended.status, ApprovalStatus::Cancelled);
    assert_eq!(calls(&fake), 0);
}

#[tokio::test]
async fn an_unanswered_card_expires() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    granted(&setup).await;
    let cards = Arc::new(Cards::default());
    let call = spawn_echo(&setup, session(cards.clone()), "hi");
    let card = cards.nth(0).await;

    // Its time runs out.
    use sea_orm::{ActiveModelTrait, Set};
    crate::db::entities::connector_approval::ActiveModel {
        id: Set(card.approval_id.clone()),
        expires_at: Set(chrono::Utc::now() - chrono::Duration::seconds(1)),
        ..Default::default()
    }
    .update(&setup.db.conn)
    .await
    .unwrap();
    setup.connectors.expire_approvals().await;

    let output = finished(call).await;
    assert!(text(&output).contains("in time"), "{}", text(&output));
    assert_eq!(
        records(&setup).await[0].state,
        ExecutionState::ApprovalExpired
    );
    assert!(matches!(
        answer(&setup, &card, ApprovalAnswer::Once).await,
        Err(AnswerError::Expired)
    ));
}

#[tokio::test]
async fn a_proxy_hanging_up_takes_its_card_down() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = Arc::new(asking(&fake).await);
    granted(&setup).await;
    let cards = Arc::new(Cards::default());
    let call = spawn_echo(&setup, session(cards.clone()), "hi");
    let card = cards.nth(0).await;
    call.abort();
    let _ = call.await;

    let ended = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let approval = approvals::approval(&setup.db.conn, &card.approval_id)
                .await
                .unwrap()
                .unwrap();
            if approval.status != ApprovalStatus::Pending
                && !cards.cleared.lock().unwrap().is_empty()
            {
                return approval;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the card came down");
    assert_eq!(ended.status, ApprovalStatus::Cancelled);
    assert!(matches!(
        answer(&setup, &card, ApprovalAnswer::Once).await,
        Err(AnswerError::AlreadyResolved { .. })
    ));
    assert_eq!(calls(&fake), 0);
}

#[tokio::test]
async fn with_no_one_to_ask_nothing_is_sent() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = asking(&fake).await;
    granted(&setup).await;
    let output = setup
        .connectors
        .call(&anyone(), &setup.connector, "echo", args("hi"))
        .await;
    assert!(
        text(&output).contains("No one can answer"),
        "{}",
        text(&output)
    );
    assert_eq!(calls(&fake), 0);
}

/// The ids of what a session outside every workspace is offered.
async fn offered(setup: &Setup, agent: &str, engine: bool) -> Vec<String> {
    setup
        .connectors
        .offered(std::path::Path::new("/nowhere"), agent, engine)
        .await
        .into_iter()
        .map(|o| o.connector.id)
        .collect()
}

#[tokio::test]
async fn a_session_is_offered_a_connector_it_may_use_some_tool_of() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = asking(&fake).await;
    let id = setup.connector.clone();
    assert!(offered(&setup, "codex", false).await.is_empty(), "no grant");

    let grant = grants::set_grant(
        &setup.db.conn,
        &id,
        Scope {
            workspace_id: None,
            agent: Some("codex".into()),
        },
        Fallback::Deny,
        Fallback::Deny,
    )
    .await
    .unwrap()
    .id;
    assert!(
        offered(&setup, "codex", false).await.is_empty(),
        "every tool denied"
    );

    grants::set_tool_policy(&setup.db.conn, grant, "echo", Some(ToolPolicy::Ask))
        .await
        .unwrap();
    assert_eq!(offered(&setup, "codex", false).await, [id.clone()]);
    assert!(
        offered(&setup, "claude", false).await.is_empty(),
        "the grant is Codex's"
    );
    assert!(
        offered(&setup, "codex", true).await.is_empty(),
        "engine sessions get none"
    );

    store::set_tool_enabled(&setup.db.conn, &id, "echo", false)
        .await
        .unwrap();
    assert!(
        offered(&setup, "codex", false).await.is_empty(),
        "every tool is off"
    );
    store::set_tool_enabled(&setup.db.conn, &id, "echo", true)
        .await
        .unwrap();
    store::set_enabled(&setup.db.conn, &id, false)
        .await
        .unwrap();
    assert!(
        offered(&setup, "codex", false).await.is_empty(),
        "the connector is off"
    );
    store::set_enabled(&setup.db.conn, &id, true).await.unwrap();
    assert_eq!(offered(&setup, "codex", false).await, [id.clone()]);

    setup.connectors.revoke(&id).await.unwrap();
    assert!(offered(&setup, "codex", false).await.is_empty(), "revoked");
}

#[tokio::test]
async fn a_change_to_any_connector_or_grant_wakes_every_proxy() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = active(&fake).await;
    let (one, other) = (
        setup.connectors.runtime(&setup.connector),
        setup.connectors.runtime("another"),
    );
    let seen = other.revision();
    one.changed();
    let next = tokio::time::timeout(Duration::from_secs(5), other.changed_since(seen))
        .await
        .expect("another connector's proxies list again");
    setup.connectors.exposure_changed();
    tokio::time::timeout(Duration::from_secs(5), one.changed_since(next))
        .await
        .expect("a grant change makes them list again");
}

/// The names `session` is shown on the setup's connector.
async fn shown(setup: &Setup, session: &CallSession) -> Vec<String> {
    let (_, tools) = setup
        .connectors
        .exposed_tools(session, &setup.connector)
        .await
        .unwrap();
    tools.into_iter().map(|t| t.name).collect()
}

#[tokio::test]
async fn a_session_is_shown_the_tools_that_are_on_and_not_denied() {
    let fake = FakeMcp::new(Era::Modern);
    fake.set_tools(vec![
        tool("read", "Reads"),
        tool("wipe", "Wipes"),
        tool("write", "Writes"),
    ]);
    let setup = asking(&fake).await;
    assert!(shown(&setup, &anyone()).await.is_empty(), "no grant");
    let grant = granted(&setup).await;
    assert_eq!(shown(&setup, &anyone()).await, ["read", "wipe", "write"]);

    grants::set_tool_policy(&setup.db.conn, grant, "wipe", Some(ToolPolicy::Deny))
        .await
        .unwrap();
    store::set_tool_enabled(&setup.db.conn, &setup.connector, "write", false)
        .await
        .unwrap();
    assert_eq!(shown(&setup, &anyone()).await, ["read"]);
    let mut engine = anyone();
    engine.engine = true;
    assert!(shown(&setup, &engine).await.is_empty(), "engine sessions");
}

#[tokio::test]
async fn a_tool_that_is_off_is_never_sent() {
    let fake = FakeMcp::new(Era::Modern);
    let setup = active(&fake).await;
    store::set_tool_enabled(&setup.db.conn, &setup.connector, "echo", false)
        .await
        .unwrap();
    let output = setup
        .connectors
        .call(&anyone(), &setup.connector, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert!(text(&output).contains("turned off"), "{}", text(&output));
    assert_eq!(calls(&fake), 0);
    assert_eq!(
        outcomes(&setup).await,
        [(ExecutionState::Rejected, Some("not_exposed".into()))]
    );
}

/// A signed-in connector, validated, whose every tool every session may run.
async fn active_signed_in(rig: &Rig) -> Setup {
    let setup = signed_in(rig).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    let grant = granted(&setup).await;
    grants::allow_all(&setup.db.conn, grant).await.unwrap();
    setup
}

#[tokio::test]
async fn a_locked_keychain_during_refresh_says_unlock() {
    let rig = rig().await;
    // Every token it issues is about to expire, so each request refreshes.
    rig.auth.configure(|s| s.expires_in = 30);
    let setup = active_signed_in(&rig).await;
    let id = &setup.connector;
    let kept = setup.secrets.names();

    setup
        .secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let before = calls(&rig.fake);
    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert!(text(&output).contains("Unlock it"), "{}", text(&output));
    assert_eq!(calls(&rig.fake), before, "the call wasn't sent");
    // Not a sign-out: the connector is as it was and its tokens are kept.
    let connector = store::connector(&setup.db.conn, id).await.unwrap().unwrap();
    assert_eq!(connector.status, store::ConnectorStatus::Active);
    assert_eq!(setup.secrets.names(), kept);

    setup
        .secrets
        .broken
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert!(!output.is_error, "{output:?}");
    assert_eq!(text(&output), "hi");
}

#[tokio::test]
async fn a_token_echoed_by_the_service_is_redacted() {
    let rig = rig().await;
    let setup = active_signed_in(&rig).await;
    let id = &setup.connector;
    let tokens = oauth::token_values(&*setup.secrets, id);
    assert_eq!(tokens.len(), 2, "an access token and a refresh token");
    for token in &tokens {
        rig.fake.on_call(
            "echo",
            CallBehaviour::RpcError {
                code: -32000,
                message: format!("not allowed for {token}"),
            },
        );
        let output = setup
            .connectors
            .call(&anyone(), id, "echo", args("hi"))
            .await;
        assert!(output.is_error);
        assert!(text(&output).contains("[redacted]"), "{}", text(&output));
        assert!(!text(&output).contains(token.as_str()), "{}", text(&output));
    }
    // The same on the record of a failed validation.
    let auth = store::definition_auth(
        &setup.db.conn,
        &store::connector(&setup.db.conn, id)
            .await
            .unwrap()
            .unwrap()
            .definition_id,
    )
    .await
    .unwrap()
    .unwrap();
    let shown = credentials::redact(&*setup.secrets, id, &auth, &format!("sent {}", tokens[0]));
    assert_eq!(shown, "sent [redacted]");
}

#[tokio::test]
async fn a_refused_refresh_during_a_call_asks_for_a_new_sign_in_once() {
    let rig = rig().await;
    // Every token it issues is about to expire, so each request refreshes.
    rig.auth.configure(|s| s.expires_in = 30);
    let setup = active_signed_in(&rig).await;
    let id = &setup.connector;
    let mut updated = setup.connectors.subscribe_changes();
    rig.auth.configure(|s| s.fail_next_refresh = true);
    let refreshes = |rig: &Rig| {
        rig.auth
            .token_requests()
            .iter()
            .filter(|r| r.form["grant_type"] == "refresh_token")
            .count()
    };
    let before = (refreshes(&rig), calls(&rig.fake));

    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert_eq!(
        (refreshes(&rig) - before.0, calls(&rig.fake) - before.1),
        (1, 0),
        "one refresh, and nothing sent to the service"
    );
    let connector = store::connector(&setup.db.conn, id).await.unwrap().unwrap();
    assert_eq!(connector.status, store::ConnectorStatus::NeedsReauth);
    assert_eq!(connector.last_error.as_deref(), Some("Sign in again"));
    assert_eq!(updated.try_recv().ok().as_deref(), Some(id.as_str()));
}

#[tokio::test]
async fn an_expired_token_with_no_refresh_token_asks_for_a_new_sign_in() {
    let rig = rig().await;
    let setup = signed_in(&rig).await;
    let id = &setup.connector;
    let mut stored = oauth::load_tokens(&*setup.secrets, id, &rig.auth.issuer()).unwrap();
    setup.connectors.validate(id).await.unwrap();
    grants::allow_all(&setup.db.conn, granted(&setup).await)
        .await
        .unwrap();
    // Then the token is kept with nothing to refresh it, and has expired.
    stored.tokens.refresh_token = None;
    stored.tokens.expires_at = Some(chrono::Utc::now() - chrono::Duration::seconds(5));
    oauth::save_tokens(&*setup.secrets, id, &stored).unwrap();
    // The upstream in use is the one holding the old expiry: open afresh.
    setup
        .connectors
        .runtime(id)
        .replace(None, ShutdownReason::Idle)
        .await;

    let before = calls(&rig.fake);
    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert_eq!(calls(&rig.fake), before);
    let connector = store::connector(&setup.db.conn, id).await.unwrap().unwrap();
    assert_eq!(connector.status, store::ConnectorStatus::NeedsReauth);
}

#[tokio::test]
async fn a_service_that_starts_asking_for_a_sign_in_is_told_plainly_and_waits_for_one() {
    const OAUTH: &str = r#"Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp""#;
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    let setup = setup_with(&server.url(), UserAuth::None, None).await;
    let id = &setup.connector;
    setup.connectors.validate(id).await.unwrap();
    grants::allow_all(&setup.db.conn, granted(&setup).await)
        .await
        .unwrap();
    // After a Host restart nothing is open, and the service now wants a sign-in.
    setup
        .connectors
        .runtime(id)
        .replace(None, ShutdownReason::Idle)
        .await;
    server.challenge_with(OAUTH);
    let mut updated = setup.connectors.subscribe_changes();

    let output = setup
        .connectors
        .call(&anyone(), id, "echo", args("hi"))
        .await;
    assert!(output.is_error);
    assert_eq!(
        text(&output),
        "The fake_work connector's service needs a sign-in, which only the person can do."
    );
    assert_eq!(calls(&fake), 0);
    let connector = store::connector(&setup.db.conn, id).await.unwrap().unwrap();
    assert_eq!(connector.status, store::ConnectorStatus::NeedsReauth);
    assert_eq!(
        connector.last_error.as_deref(),
        Some("The service needs a sign-in")
    );
    assert_eq!(updated.try_recv().ok().as_deref(), Some(id.as_str()));
}
