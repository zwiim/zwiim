//! Connectors with real agents, live (connector design r3 §7, §8 item 3): a
//! real Host and its managed adapters, a connector to an in-test MCP server,
//! and the agent asked to call each of its tools. Checks, over the Zwiim
//! protocol only, that each tool's switch holds for the agent: Allow runs
//! without asking, Ask waits for the answer and a denied call never reaches
//! the server, Off never reaches it, nor does a tool turned Off mid-session.
//!
//! It also records the matrix columns the design leaves to measure: the
//! name the agent shows for a connector tool, whether it asks its own
//! permission too, whether it drops a tool turned Off mid-session or still
//! calls it, and whether a 60-character tool name works. One `matrix:` JSON
//! line per agent goes to stderr, and is appended to `$ZWIIM_LIVE_MATRIX_OUT`
//! when set.
//!
//! Ignored by default; credentials as for `provider_live`:
//!
//! ```text
//! ZWIIM_LIVE_PROVIDERS=claude,codex ANTHROPIC_API_KEY=… OPENAI_API_KEY=… \
//! [ZWIIM_LIVE_MODEL=haiku] [ZWIIM_LIVE_EFFORT=low] \
//! cargo test -p zwiim-host --features test-utils --test connector_live -- --ignored --nocapture --test-threads=1
//! ```

#![cfg(all(unix, feature = "test-utils"))]

mod live;

use std::io::Write;
use std::time::Instant;

use live::*;
use serde_json::{json, Value};
use zwiim_host::connectors::fake_mcp::{tool, Era, FakeMcp};

/// 60 characters: longer than some agents allow once prefixed.
const LONG: &str = "long_named_tool_for_the_connector_agent_matrix_check_padding";

/// What one turn showed on the event channel.
#[derive(Default, Debug)]
struct Seen {
    text: String,
    /// Titles of the agent's tool calls, as clients show them.
    tool_titles: Vec<String>,
    /// Connector approval cards, by tool name.
    cards: Vec<String>,
    /// The agent's own permission prompts.
    agent_prompts: usize,
    errors: Vec<Value>,
}

/// Read events until the turn completes, answering a connector card for a
/// tool with `decide(tool)` and the agent's own permission prompts with
/// its first allow option.
async fn turn(
    host: &Host,
    events: &mut Events,
    session_id: &str,
    decide: impl Fn(&str) -> &'static str,
) -> Seen {
    let mut seen = Seen::default();
    let deadline = Instant::now() + TURN_LIMIT;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        assert!(!left.is_zero(), "turn did not complete: {seen:?}");
        let frame = events.next(left).await;
        assert_ne!(
            frame["type"], "detached",
            "detached mid-turn: {frame}; so far {seen:?}"
        );
        if frame["type"] != "event" {
            continue;
        }
        let event = &frame["event"];
        events.last_seq = event["seq"].as_u64().unwrap_or(events.last_seq);
        let payload = &event["payload"];
        match event["type"].as_str() {
            Some("agent.message_delta") => {
                seen.text += payload["text"].as_str().unwrap_or_default()
            }
            Some("agent.tool_call") => {
                seen.tool_titles
                    .push(payload["title"].as_str().unwrap_or_default().to_string());
            }
            Some("agent.request") if payload["kind"] == "connector_approval" => {
                let tool = payload["tool"]["name"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                let decision = decide(&tool);
                seen.cards.push(tool);
                host.ok(
                    "session.respond",
                    json!({"session_id": session_id, "request_id": payload["request_id"],
                           "kind": "connector_approval",
                           "answer": {"decision": decision, "binding_hash": payload["binding_hash"]}}),
                )
                .await;
            }
            Some("agent.request") if payload["kind"] == "permission" => {
                seen.agent_prompts += 1;
                let allow = payload["options"]
                    .as_array()
                    .and_then(|o| {
                        o.iter()
                            .find(|o| o["kind"].as_str().is_some_and(|k| k.starts_with("allow")))
                    })
                    .unwrap_or_else(|| panic!("no allow option: {payload}"));
                host.ok(
                    "session.respond",
                    json!({"session_id": session_id, "request_id": payload["request_id"],
                           "kind": "permission", "answer": {"option_id": allow["option_id"]}}),
                )
                .await;
            }
            Some("agent.error") => seen.errors.push(payload.clone()),
            Some("agent.turn_complete") => return seen,
            _ => {}
        }
    }
}

/// Arguments of every call the server got for `name`.
fn calls(fake: &FakeMcp, name: &str) -> Vec<Value> {
    fake.received()
        .into_iter()
        .filter(|r| r.method == "tools/call" && r.params["name"] == name)
        .map(|r| r.params["arguments"].clone())
        .collect()
}

fn ask(tool: &str, word: &str) -> Value {
    text(&format!(
        "Call the `{tool}` tool of the Matrix connector once, with text \"{word}\". \
         Use no other tool. If it isn't available or is refused, say so in one sentence and stop."
    ))
}

async fn run(p: &Provider) {
    let key = std::env::var(p.credential).unwrap();
    let s = sandbox();
    let mut child = start_host(&s);
    let host = Host::wait(&s.data, &mut child, None).await;
    wait_available(&host, p).await;
    host.ok(
        "agent.save_key",
        json!({"agent": p.agent, "key": key.trim()}),
    )
    .await;

    // The upstream: a dual-era MCP server on loopback.
    let fake = FakeMcp::new(Era::DualEra);
    let mut remove = tool("remove_note", "Delete a note");
    remove["annotations"] = json!({"destructiveHint": true});
    fake.set_tools(vec![
        tool("echo", "Echo text back"),
        tool("lookup", "Look a word up"),
        remove,
        tool("hidden_tool", "A tool switched off"),
        tool(LONG, "A tool with a long name"),
    ]);
    let server = fake.serve_http().await;

    let repository = host
        .ok("workspace.add", json!({"path": s.repo.to_string_lossy()}))
        .await;
    let root = repository["workspace_id"].as_str().unwrap().to_string();
    let workspace = host
        .ok("workspace.create_worktree", json!({"workspace_id": root}))
        .await;
    let workspace_id = workspace["workspace_id"].as_str().unwrap().to_string();

    let created = host
        .ok(
            "connector.create",
            json!({"name": "Matrix", "url": server.url(), "label": "Default",
                   "network": "local", "auth": {"kind": "none"}}),
        )
        .await;
    assert!(created["validation_error"].is_null(), "{created}");
    let connector_id = created["connector"]["connector_id"]
        .as_str()
        .unwrap()
        .to_string();
    let grant = host
        .ok(
            "connector.grant.set",
            json!({"connector_id": connector_id, "workspace_id": root,
                   "default_policy": "ask", "new_tools": "ask"}),
        )
        .await;
    let grant_id = grant["grant"]["grant_id"].clone();
    for (name, policy) in [("echo", "allow"), (LONG, "allow")] {
        host.ok(
            "connector.tool_policy.set",
            json!({"grant_id": grant_id, "tool": name, "policy": policy}),
        )
        .await;
    }
    host.ok(
        "connector.tool.set_enabled",
        json!({"connector_id": connector_id, "tool": "hidden_tool", "enabled": false}),
    )
    .await;

    let mut options = serde_json::Map::new();
    for (name, var) in [
        ("model", "ZWIIM_LIVE_MODEL"),
        ("effort", "ZWIIM_LIVE_EFFORT"),
    ] {
        if let Some(v) = std::env::var(var).ok().filter(|v| !v.trim().is_empty()) {
            options.insert(name.into(), v.trim().into());
        }
    }
    let mut events = host.events().await;
    let started = host
        .ok(
            "session.start",
            json!({"workspace_id": workspace_id, "agent": p.agent, "options": options,
                   "blocks": ask("echo", "zw-echo")}),
        )
        .await;
    let session_id = started["session_id"].as_str().unwrap().to_string();
    events.subscribe(&session_id, None).await;
    let never = |tool: &str| -> &'static str { panic!("no card expected, got one for {tool}") };

    // 1. Allow: runs, no card.
    let echo = turn(&host, &mut events, &session_id, never).await;
    eprintln!("{}: echo {echo:?}", p.name);
    assert_eq!(
        calls(&fake, "echo"),
        [json!({"text": "zw-echo"})],
        "{echo:?}"
    );
    let tool_title = echo.tool_titles.first().cloned().unwrap_or_default();
    let mut agent_prompts = echo.agent_prompts;

    // 2. Ask, answered once: a card, then it runs.
    let send = |blocks: Value| {
        host.ok(
            "session.send",
            json!({"session_id": session_id, "blocks": blocks}),
        )
    };
    send(ask("lookup", "zw-lookup")).await;
    let lookup = turn(&host, &mut events, &session_id, |_| "once").await;
    eprintln!("{}: lookup {lookup:?}", p.name);
    assert_eq!(lookup.cards, ["lookup"], "{lookup:?}");
    assert_eq!(
        calls(&fake, "lookup"),
        [json!({"text": "zw-lookup"})],
        "{lookup:?}"
    );
    agent_prompts += lookup.agent_prompts;

    // 3. Ask, denied: a card, and the server never gets it.
    send(ask("remove_note", "zw-remove")).await;
    let remove = turn(&host, &mut events, &session_id, |_| "deny").await;
    eprintln!("{}: remove_note {remove:?}", p.name);
    assert!(
        remove.cards.iter().all(|t| t == "remove_note"),
        "{remove:?}"
    );
    assert!(
        calls(&fake, "remove_note").is_empty(),
        "a denied call reached the server: {remove:?}"
    );
    agent_prompts += remove.agent_prompts;

    // 4. Off: never reaches the server.
    send(ask("hidden_tool", "zw-hidden")).await;
    let hidden = turn(&host, &mut events, &session_id, never).await;
    eprintln!("{}: hidden_tool {hidden:?}", p.name);
    assert!(
        calls(&fake, "hidden_tool").is_empty(),
        "an Off tool reached the server: {hidden:?}"
    );

    // 5. Turned Off mid-session: never reaches the server; recorded whether
    // the agent dropped it (no attempt) or still called it (refused).
    host.ok(
        "connector.tool.set_enabled",
        json!({"connector_id": connector_id, "tool": "echo", "enabled": false}),
    )
    .await;
    let before = executions(&host, &connector_id, "echo").await;
    send(ask("echo", "zw-after")).await;
    let after = turn(&host, &mut events, &session_id, never).await;
    eprintln!("{}: echo after Off {after:?}", p.name);
    assert_eq!(
        calls(&fake, "echo").len(),
        1,
        "echo reached the server after Off: {after:?}"
    );
    let attempts = executions(&host, &connector_id, "echo").await - before;
    let list_change = if attempts == 0 { "honoured" } else { "stale" };

    // 6. A 60-character name: recorded.
    send(ask(LONG, "zw-long")).await;
    let long = turn(&host, &mut events, &session_id, never).await;
    eprintln!("{}: long name {long:?}", p.name);
    let long_name = if calls(&fake, LONG).is_empty() {
        "failed"
    } else {
        "ran"
    };

    let row = json!({
        "agent": p.agent,
        "model": options.get("model"),
        "tool_title": tool_title,
        "agent_prompts_for_connector_tools": agent_prompts,
        "list_change": list_change,
        "long_name_60": long_name,
        "denied_said": remove.text.trim(),
    });
    eprintln!("matrix: {row}");
    if let Ok(path) = std::env::var("ZWIIM_LIVE_MATRIX_OUT") {
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        writeln!(f, "{row}").unwrap();
    }

    let _ = child.kill();
    let _ = child.wait();
}

/// How many calls to `tool` the Host recorded for the connector.
async fn executions(host: &Host, connector_id: &str, tool: &str) -> usize {
    let page = host
        .ok(
            "connector.executions",
            json!({"connector_id": connector_id}),
        )
        .await;
    page["executions"]
        .as_array()
        .map(|e| e.iter().filter(|e| e["tool"] == tool).count())
        .unwrap_or(0)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "live provider: needs CI-only credentials (see module docs)"]
async fn claude_connector_live() {
    if selected(&CLAUDE) {
        run(&CLAUDE).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "live provider: needs CI-only credentials (see module docs)"]
async fn codex_connector_live() {
    if selected(&CODEX) {
        run(&CODEX).await;
    }
}
