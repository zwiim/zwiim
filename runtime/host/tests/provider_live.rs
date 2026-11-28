//! Supported providers, live: a real Host with its managed adapters talks to
//! the real vendor. Each test checks, over the Zwiim protocol only, that the
//! agent advertises its models, starts a session, streams a reply, changes
//! effort, cancels a turn, reports errors, resumes after a reconnect and after
//! a Host restart. The key reaches the Host the way a user's does: saved
//! through `agent.save_key`, never in the Host's environment, and never
//! written anywhere but the Host's key store.
//!
//! Ignored by default. Run with dedicated CI-only credentials, never personal
//! ones and never committed:
//!
//! ```text
//! ZWIIM_LIVE_PROVIDERS=claude,codex \
//! ANTHROPIC_API_KEY=… OPENAI_API_KEY=… \
//! [ZWIIM_LIVE_EXPECTED_MODELS_CLAUDE=a,b] [ZWIIM_LIVE_EXPECTED_MODELS_CODEX=c,d] \
//! [ZWIIM_LIVE_MODEL=haiku] [ZWIIM_LIVE_EFFORT=low] \
//! cargo test -p zwiim-host --test provider_live -- --ignored --nocapture --test-threads=1
//! ```
//!
//! The Host runs in a temporary home with the vendors' config directories
//! inside it, so a developer machine's own logins are never used.

#![cfg(unix)]

mod live;

use std::path::{Path, PathBuf};

use live::*;
use serde_json::json;

/// Files under `dir` holding `key`, but for the Host's own key store.
fn files_holding(dir: &Path, key: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else {
            continue;
        };
        for e in entries.flatten() {
            let path = e.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.file_name().is_some_and(|n| n != "agent-keys.json")
                && std::fs::read(&path)
                    .is_ok_and(|b| b.windows(key.len()).any(|w| w == key.as_bytes()))
            {
                found.push(path);
            }
        }
    }
    found
}

async fn run(p: &Provider) {
    let key = std::env::var(p.credential).unwrap();
    let key = key.trim();
    let s = sandbox();
    let mut child = start_host(&s);
    let host = Host::wait(&s.data, &mut child, None).await;
    wait_available(&host, p).await;

    // Sign in with an API key, as Settings → Agents does.
    let before = sign_in(&host, p).await;
    assert_eq!(before["connected"], false, "{before}");
    let saved = host
        .ok("agent.save_key", json!({"agent": p.agent, "key": key}))
        .await;
    assert!(!saved.to_string().contains(key), "the key came back");
    assert_eq!(saved["connected"], true, "{saved}");
    assert_eq!(saved["method"], "api_key", "{saved}");
    assert_eq!(saved["saved_key"], true, "{saved}");
    let repository = host
        .ok("workspace.add", json!({"path": s.repo.to_string_lossy()}))
        .await;
    // Sessions run in a worktree, not in the repository folder.
    let workspace = host
        .ok(
            "workspace.create_worktree",
            json!({"workspace_id": repository["workspace_id"]}),
        )
        .await;
    let workspace_id = workspace["workspace_id"].as_str().unwrap().to_string();

    // Session start and streaming, on the model and effort asked for (the
    // cheapest that works), else the agent's defaults.
    let mut options = serde_json::Map::new();
    for (name, var) in [
        ("model", "ZWIIM_LIVE_MODEL"),
        ("effort", "ZWIIM_LIVE_EFFORT"),
    ] {
        if let Some(v) = std::env::var(var).ok().filter(|v| !v.trim().is_empty()) {
            options.insert(name.into(), v.trim().into());
        }
    }
    eprintln!("{}: session options {options:?}", p.name);
    let mut events = host.events().await;
    let started = host
        .ok(
            "session.start",
            json!({"workspace_id": workspace_id, "agent": p.agent, "options": options,
                   "blocks": text("Reply with exactly one word: pong. Do not use tools.")}),
        )
        .await;
    let session_id = started["session_id"].as_str().unwrap().to_string();
    let snapshot = events.subscribe(&session_id, None).await;
    assert_eq!(snapshot["type"], "snapshot", "{snapshot}");
    let epoch = snapshot["epoch"].as_str().unwrap_or_default().to_string();
    let first = events.turn(None::<std::future::Ready<()>>).await;
    eprintln!("{}: first turn {first:?}", p.name);
    assert!(first.errors.is_empty(), "{first:?}");
    assert!(first.deltas >= 1, "no streamed text: {first:?}");
    assert!(first.text.to_lowercase().contains("pong"), "{first:?}");

    // Advertised models, expected against actual.
    let options = host
        .ok("session.options", json!({"session_id": session_id}))
        .await["options"]
        .clone();
    let models: Vec<String> = options["model"]["values"]
        .as_array()
        .map(|v| {
            v.iter()
                .filter_map(|m| m["value"].as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    eprintln!("{}: advertised models {models:?}", p.name);
    assert!(!models.is_empty(), "no models advertised: {options}");
    let expected_var = format!("ZWIIM_LIVE_EXPECTED_MODELS_{}", p.name.to_uppercase());
    if let Ok(expected) = std::env::var(&expected_var) {
        let missing: Vec<&str> = expected
            .split(',')
            .map(str::trim)
            .filter(|m| !m.is_empty() && !models.iter().any(|x| x == m))
            .collect();
        assert!(
            missing.is_empty(),
            "{expected_var}: not advertised {missing:?}; actual {models:?}"
        );
    }

    // Effort, where the model offers it.
    if let Some(values) = options["effort"]["values"].as_array() {
        let current = options["effort"]["current"].as_str().unwrap_or_default();
        if let Some(other) = values
            .iter()
            .filter_map(|v| v["value"].as_str())
            .find(|v| *v != current)
        {
            let set = host
                .ok(
                    "session.set_options",
                    json!({"session_id": session_id, "effort": other}),
                )
                .await;
            assert_eq!(set["options"]["effort"]["current"], other, "{set}");
        }
    }

    // A refused option is a Zwiim error, and changes nothing.
    let refused = host
        .call(
            "session.set_options",
            json!({"session_id": session_id, "model": "zwiim-no-such-model"}),
        )
        .await
        .expect_err("an unknown model was accepted");
    assert_eq!(refused["error"]["code"], "option_unavailable", "{refused}");

    // Cancel a turn once it is streaming.
    host.ok(
        "session.send",
        json!({"session_id": session_id,
               "blocks": text("Count from 1 to 400, one number per line. Do not use tools.")}),
    )
    .await;
    let cancel = async {
        host.ok("session.cancel", json!({"session_id": session_id}))
            .await;
    };
    let cancelled = events.turn(Some(cancel)).await;
    eprintln!(
        "{}: cancelled turn stop_reason={:?}",
        p.name, cancelled.stop_reason
    );
    assert_eq!(
        cancelled.stop_reason.as_deref(),
        Some("cancelled"),
        "{cancelled:?}"
    );

    // Reconnect: a new event channel resumes from the last seen event.
    let seen = events.last_seq;
    drop(events);
    let mut events = host.events().await;
    let resumed = events.subscribe(&session_id, Some((seen, &epoch))).await;
    assert!(
        matches!(resumed["type"].as_str(), Some("replay" | "snapshot")),
        "{resumed}"
    );
    host.ok(
        "session.send",
        json!({"session_id": session_id, "blocks": text("Reply with exactly one word: again.")}),
    )
    .await;
    let again = events.turn(None::<std::future::Ready<()>>).await;
    assert!(again.text.to_lowercase().contains("again"), "{again:?}");
    drop(events);

    // Host restart: the session and its history survive, and it continues.
    let written = std::fs::metadata(zwiim_host::local_host::path(&s.data))
        .and_then(|m| m.modified())
        .ok();
    let restart = host.ok("host.restart", json!({"mode": "when_idle"})).await;
    // An agent may still be settling after its turn: the Host then restarts
    // as soon as it is idle.
    assert!(
        matches!(
            restart["state"].as_str(),
            Some("restarting" | "restart_pending")
        ),
        "{restart}"
    );
    let host = Host::wait(&s.data, &mut child, written).await;
    let history = host
        .ok("session.history", json!({"session_id": session_id}))
        .await;
    let turns = history["turns"].as_array().map(Vec::len).unwrap_or(0);
    assert!(turns >= 3, "history lost across the restart: {history}");
    wait_available(&host, p).await;
    let kept = sign_in(&host, p).await;
    assert_eq!(
        kept["method"], "api_key",
        "key lost across the restart: {kept}"
    );
    // Its agent is not running until the next message, which brings it back.
    let mut events = host.events().await;
    let idle = events.subscribe(&session_id, None).await;
    assert_eq!(idle["type"], "detached", "{idle}");
    assert_eq!(idle["reason"], "session_not_live", "{idle}");
    host.ok(
        "session.send",
        json!({"session_id": session_id, "blocks": text("Reply with exactly one word: back.")}),
    )
    .await;
    let live = events.subscribe(&session_id, None).await;
    assert_eq!(live["type"], "snapshot", "{live}");
    let back = events.turn(None::<std::future::Ready<()>>).await;
    assert!(back.errors.is_empty(), "{back:?}");
    assert!(back.text.to_lowercase().contains("back"), "{back:?}");
    drop(events);

    // The key went nowhere but the key store: not SQLite, logs, diagnostics,
    // history, or a credentials file of the vendor's.
    let diagnostics = host.ok("host.diagnostics", json!({})).await;
    assert!(!diagnostics.to_string().contains(key), "key in diagnostics");
    assert!(!history.to_string().contains(key), "key in history");
    let leaked = files_holding(&s.data, key);
    assert!(leaked.is_empty(), "key written to {leaked:?}");
    if p.name == "codex" {
        let leaked = files_holding(&s.home.join(".codex"), key);
        assert!(leaked.is_empty(), "key written to {leaked:?}");
    }

    // Sign out: the key is gone and its sessions end.
    let out = host.ok("agent.sign_out", json!({"agent": p.agent})).await;
    assert_eq!(out["connected"], false, "{out}");
    assert_eq!(out["saved_key"], false, "{out}");

    // SAFETY: signalling our own child process.
    unsafe {
        libc::kill(child.id() as i32, libc::SIGTERM);
    }
    let _ = child.wait();
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "live provider: needs CI-only credentials (see module docs)"]
async fn claude_live() {
    if selected(&CLAUDE) {
        run(&CLAUDE).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "live provider: needs CI-only credentials (see module docs)"]
async fn codex_live() {
    if selected(&CODEX) {
        run(&CODEX).await;
    }
}
