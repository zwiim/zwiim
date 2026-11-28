//! Helpers shared by the live tests (`provider_live`, `connector_live`): a
//! temporary home with a real Host started in it, a Zwiim protocol client and
//! its event socket, and the supported agents' install and sign-in.
//!
//! Each test binary uses part of it.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};
use zwiim_host::local_host::LocalHostInfo;

pub const TURN_LIMIT: Duration = Duration::from_secs(240);

pub struct Provider {
    pub name: &'static str,
    pub agent: &'static str,
    pub credential: &'static str,
}

pub const CLAUDE: Provider = Provider {
    name: "claude",
    agent: "claude_code",
    credential: "ANTHROPIC_API_KEY",
};
pub const CODEX: Provider = Provider {
    name: "codex",
    agent: "codex",
    credential: "OPENAI_API_KEY",
};

/// Whether this run covers `p`. Listed without its credential is a failure,
/// not a skip: a release must not pass on a provider nobody tested.
pub fn selected(p: &Provider) -> bool {
    let listed = std::env::var("ZWIIM_LIVE_PROVIDERS")
        .unwrap_or_default()
        .split(',')
        .any(|n| n.trim() == p.name);
    if listed {
        assert!(
            std::env::var(p.credential).is_ok_and(|v| !v.trim().is_empty()),
            "{} is listed in ZWIIM_LIVE_PROVIDERS but {} is not set",
            p.name,
            p.credential
        );
    } else {
        eprintln!("{}: not in ZWIIM_LIVE_PROVIDERS, skipped", p.name);
    }
    listed
}

pub struct Sandbox {
    pub _dir: tempfile::TempDir,
    pub home: PathBuf,
    pub data: PathBuf,
    pub repo: PathBuf,
    pub port: u16,
}

pub fn sandbox() -> Sandbox {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let data = dir.path().join("data");
    let repo = home.join("project");
    std::fs::create_dir_all(&repo).unwrap();
    // The vendors' config directories exist, as on a real machine: Codex
    // refuses to start with a CODEX_HOME that does not.
    for vendor in [".claude", ".codex"] {
        std::fs::create_dir_all(home.join(vendor)).unwrap();
    }
    std::fs::write(repo.join("README.md"), "# Live provider check\n").unwrap();
    for args in [
        &["init", "-q", "-b", "main"][..],
        &["add", "."],
        &[
            "-c",
            "user.name=Zwiim CI",
            "-c",
            "user.email=ci@zwiim.invalid",
            "commit",
            "-qm",
            "init",
        ],
    ] {
        let ok = Command::new("git")
            .args(args)
            .current_dir(&repo)
            .status()
            .unwrap();
        assert!(ok.success(), "git {args:?}");
    }
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    Sandbox {
        _dir: dir,
        home,
        data,
        repo,
        port,
    }
}

pub fn start_host(s: &Sandbox) -> Child {
    Command::new(env!("CARGO_BIN_EXE_zwiim-host"))
        .env("HOME", &s.home)
        .env("CLAUDE_CONFIG_DIR", s.home.join(".claude"))
        .env("CODEX_HOME", s.home.join(".codex"))
        .env("ZWIIM_DATA_DIR", &s.data)
        .env("ZWIIM_PORT", s.port.to_string())
        .env("ZWIIM_HOST", "127.0.0.1")
        .env("ZWIIM_HOST_KEY_STORE", "file")
        .env("ZWIIM_WORKTREES_DIR", s.home.join("worktrees"))
        // The key is saved through the protocol, not inherited.
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("ANTHROPIC_AUTH_TOKEN")
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .env_remove("ZWIIM_ADAPTER_SOURCE")
        .env_remove("ZWIIM_ADAPTER_SETUP")
        .env_remove("ZWIIM_HOME")
        .env_remove("ZWIIM_TOKEN")
        .env_remove("ZWIIM_SUPERVISED")
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap()
}

pub struct Host {
    pub info: LocalHostInfo,
    pub http: reqwest::Client,
}

impl Host {
    pub async fn wait(
        data: &Path,
        child: &mut Child,
        since: Option<std::time::SystemTime>,
    ) -> Host {
        let http = reqwest::Client::new();
        let deadline = Instant::now() + Duration::from_secs(90);
        let path = zwiim_host::local_host::path(data);
        loop {
            assert!(Instant::now() < deadline, "host never became ready");
            if let Some(status) = child.try_wait().unwrap() {
                panic!("host exited: {status}");
            }
            let fresh = since.is_none_or(|t| {
                std::fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .is_ok_and(|m| m > t)
            });
            if fresh {
                if let Some(info) = std::fs::read(&path)
                    .ok()
                    .and_then(|b| serde_json::from_slice::<LocalHostInfo>(&b).ok())
                {
                    let host = Host {
                        info,
                        http: http.clone(),
                    };
                    if host.call("host.hello", json!({})).await.is_ok() {
                        return host;
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    pub async fn call(&self, op: &str, body: Value) -> Result<Value, Value> {
        let res = self
            .http
            .post(format!("{}/zwiim/v1/{op}", self.info.url))
            .bearer_auth(&self.info.token)
            .json(&body)
            .send()
            .await
            .map_err(|e| json!({"error": {"code": "network", "message": e.to_string()}}))?;
        let ok = res.status().is_success();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if ok {
            Ok(body)
        } else {
            Err(body)
        }
    }

    pub async fn ok(&self, op: &str, body: Value) -> Value {
        match self.call(op, body.clone()).await {
            Ok(v) => v,
            Err(e) => panic!("{op} {body} failed: {e}"),
        }
    }

    pub async fn events(&self) -> Events {
        let url = format!("{}/zwiim/v1/ws", self.info.url.replacen("http", "ws", 1));
        let mut req = url.into_client_request().unwrap();
        req.headers_mut().insert(
            "authorization",
            format!("Bearer {}", self.info.token).parse().unwrap(),
        );
        let (ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
        Events { ws, last_seq: 0 }
    }
}

pub type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

pub struct Events {
    pub ws: Socket,
    pub last_seq: u64,
}

/// What one turn produced on the event channel.
#[derive(Default, Debug)]
pub struct Turn {
    pub text: String,
    pub deltas: usize,
    pub stop_reason: Option<String>,
    pub errors: Vec<Value>,
}

impl Events {
    pub async fn subscribe(&mut self, session_id: &str, since: Option<(u64, &str)>) -> Value {
        let mut msg =
            json!({"op": "session.subscribe", "subscription_id": "live", "session_id": session_id});
        if let Some((seq, epoch)) = since {
            msg["since_seq"] = json!(seq);
            msg["epoch"] = json!(epoch);
        }
        self.ws.send(Message::text(msg.to_string())).await.unwrap();
        // The first frame is the snapshot or the replay, or `detached` when the
        // session's agent is not running.
        loop {
            let frame = self.next(Duration::from_secs(30)).await;
            match frame["type"].as_str() {
                Some("snapshot") => {
                    self.last_seq = frame["event_seq"].as_u64().unwrap_or(0);
                    return frame;
                }
                Some("replay") => {
                    self.last_seq = frame["high_water_seq"].as_u64().unwrap_or(0);
                    return frame;
                }
                Some("detached") => return frame,
                Some("error") => panic!("subscribe failed: {frame}"),
                _ => {}
            }
        }
    }

    pub async fn next(&mut self, limit: Duration) -> Value {
        let msg = tokio::time::timeout(limit, self.ws.next())
            .await
            .expect("no frame in time")
            .expect("event channel closed")
            .unwrap();
        match msg {
            Message::Text(t) => serde_json::from_str(&t).unwrap(),
            _ => Value::Null,
        }
    }

    /// Read events until the turn completes. `on_delta` runs once, at the
    /// first streamed text.
    pub async fn turn<F: std::future::Future<Output = ()>>(&mut self, on_delta: Option<F>) -> Turn {
        let mut turn = Turn::default();
        let mut on_delta = on_delta.map(Box::pin);
        let deadline = Instant::now() + TURN_LIMIT;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "turn did not complete: {turn:?}");
            let frame = self.next(left).await;
            if frame["type"] == "detached" {
                panic!("detached mid-turn: {frame}; so far {turn:?}");
            }
            if frame["type"] != "event" {
                continue;
            }
            let event = &frame["event"];
            self.last_seq = event["seq"].as_u64().unwrap_or(self.last_seq);
            match event["type"].as_str() {
                Some("agent.message_delta") => {
                    turn.deltas += 1;
                    turn.text += event["payload"]["text"].as_str().unwrap_or_default();
                    if let Some(f) = on_delta.take() {
                        f.await;
                    }
                }
                Some("agent.error") => turn.errors.push(event["payload"].clone()),
                Some("agent.turn_complete") => {
                    turn.stop_reason = event["payload"]["stop_reason"].as_str().map(String::from);
                    return turn;
                }
                _ => {}
            }
        }
    }
}

pub fn text(t: &str) -> Value {
    json!([{"type": "text", "text": t}])
}

pub async fn wait_available(host: &Host, p: &Provider) -> Value {
    let deadline = Instant::now() + Duration::from_secs(20 * 60);
    loop {
        let agents = host.ok("agent.list", json!({})).await;
        let a = agents
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["agent"] == p.agent)
            .unwrap_or_else(|| panic!("{} is not listed: {agents}", p.agent))
            .clone();
        assert_eq!(a["support"], "supported", "{a}");
        if a["available"] == true {
            return a;
        }
        let reason = a["reason"].as_str().unwrap_or_default();
        assert!(
            matches!(reason, "installing" | "needs_network" | "not_installed"),
            "{} cannot run: {a}",
            p.name
        );
        if reason != "installing" {
            let _ = host.call("agent.setup", json!({"agent": p.agent})).await;
        }
        assert!(
            Instant::now() < deadline,
            "{} never became available: {a}",
            p.name
        );
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

/// This provider's sign-in, as `agent.auth_status` reports it.
pub async fn sign_in(host: &Host, p: &Provider) -> Value {
    let all = host.ok("agent.auth_status", json!({})).await;
    all.as_array()
        .unwrap()
        .iter()
        .find(|a| a["agent"] == p.agent)
        .unwrap_or_else(|| panic!("no sign-in status for {}: {all}", p.agent))
        .clone()
}
