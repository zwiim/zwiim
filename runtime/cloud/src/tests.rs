//! The Cloud end to end over real sockets: enrollment, presence, tickets,
//! rendezvous, relay, restart and TLS. Hosts and devices here are minimal
//! stand-ins speaking the wire contract in `proto`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::http::HeaderName;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::{Signer, SigningKey};
use futures_util::{SinkExt, StreamExt};
use rand::RngCore;
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use crate::auth::tests::{jwt, SECRET};
use crate::auth::AuthConfig;
use crate::proto::*;
use crate::serve::{self, Running};
use crate::server::{Config, Direction, Limits, Timing};
use crate::usage::{self, Channel, PlanLimits};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;
type Taps = Arc<Mutex<Vec<(Direction, Vec<u8>)>>>;

const WAIT: Duration = Duration::from_secs(5);

fn fast() -> Timing {
    Timing {
        presence_timeout: Duration::from_secs(5),
        enrollment_ttl: Duration::from_secs(60),
        ticket_ttl: Duration::from_secs(30),
        dial_timeout: Duration::from_millis(500),
        hello_timeout: Duration::from_secs(2),
        authorize_timeout: Duration::from_millis(500),
    }
}

struct TestCloud {
    dir: tempfile::TempDir,
    running: Option<Running>,
    url: String,
    taps: Taps,
    http: reqwest::Client,
}

fn config(url: &str, dir: &std::path::Path, timing: Timing, taps: &Taps) -> Config {
    config_limited(url, dir, timing, Limits::default(), taps)
}

fn config_limited(url: &str, dir: &std::path::Path, timing: Timing, limits: Limits, taps: &Taps) -> Config {
    let taps = taps.clone();
    Config {
        public_url: url.to_string(),
        data_dir: dir.join("cloud"),
        auth: AuthConfig {
            hs256_secret: Some(SECRET.to_vec()),
            audience: "authenticated".into(),
            ..Default::default()
        },
        timing,
        limits,
        relay_tap: Some(Arc::new(move |d, bytes: &[u8]| taps.lock().unwrap().push((d, bytes.to_vec())))),
        usage_store: None,
        client_ip_header: None,
    }
}

impl TestCloud {
    async fn start(timing: Timing) -> Self {
        Self::start_limited(timing, Limits::default()).await
    }

    async fn start_limited(timing: Timing, limits: Limits) -> Self {
        Self::start_with(timing, limits, None).await
    }

    async fn start_with(timing: Timing, limits: Limits, store: Option<Arc<dyn usage::Store>>) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let taps = Taps::default();
        let config = Config { usage_store: store, ..config_limited(&url, dir.path(), timing, limits, &taps) };
        let running = serve::start(config, listener, None).unwrap();
        Self { dir, running: Some(running), url, taps, http: reqwest::Client::new() }
    }

    async fn stop(&mut self) {
        self.running.take().unwrap().stop().await;
    }

    /// Start again on the same address and data directory, trusting
    /// `header` for the client's address.
    async fn restart_with_header(&mut self, header: HeaderName, limits: Limits) {
        if let Some(running) = self.running.take() {
            running.stop().await;
        }
        let addr = self.url.strip_prefix("http://").unwrap();
        let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
        let config = Config {
            client_ip_header: Some(header),
            ..config_limited(&self.url, self.dir.path(), fast(), limits, &self.taps)
        };
        self.running = Some(serve::start(config, listener, None).unwrap());
    }

    /// Start again on the same address and data directory.
    async fn restart(&mut self, timing: Timing) {
        if let Some(running) = self.running.take() {
            running.stop().await;
        }
        let addr = self.url.strip_prefix("http://").unwrap();
        let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
        let running = serve::start(config(&self.url, self.dir.path(), timing, &self.taps), listener, None).unwrap();
        self.running = Some(running);
    }

    async fn post(&self, path: &str, bearer: Option<&str>, body: Value) -> (u16, Value) {
        let mut req = self.http.post(format!("{}{path}", self.url)).json(&body);
        if let Some(b) = bearer {
            req = req.bearer_auth(b);
        }
        let res = req.send().await.unwrap();
        (res.status().as_u16(), res.json().await.unwrap_or(Value::Null))
    }

    async fn delete(&self, path: &str, bearer: Option<&str>) -> (u16, Value) {
        let mut req = self.http.delete(format!("{}{path}", self.url));
        if let Some(b) = bearer {
            req = req.bearer_auth(b);
        }
        let res = req.send().await.unwrap();
        (res.status().as_u16(), res.json().await.unwrap_or(Value::Null))
    }

    async fn get(&self, path: &str, bearer: Option<&str>) -> (u16, Value) {
        let mut req = self.http.get(format!("{}{path}", self.url));
        if let Some(b) = bearer {
            req = req.bearer_auth(b);
        }
        let res = req.send().await.unwrap();
        (res.status().as_u16(), res.json().await.unwrap_or(Value::Null))
    }

    async fn enrollment_token(&self, user: &str) -> String {
        let (status, body) = self.post(ENROLLMENTS_PATH, Some(&jwt(user)), json!({})).await;
        assert_eq!(status, 200, "{body}");
        body["enrollment_token"].as_str().unwrap().to_string()
    }

    async fn ws(&self, path: &str) -> Ws {
        tokio_tungstenite::connect_async(ws_url(&self.url, path)).await.unwrap().0
    }

    async fn hosts(&self, user: &str) -> Vec<HostInfo> {
        let (status, body) = self.get(HOSTS_PATH, Some(&jwt(user))).await;
        assert_eq!(status, 200, "{body}");
        serde_json::from_value(body).unwrap()
    }

    async fn ticket(&self, user: &str, host_id: &str) -> (u16, Value) {
        self.post(&tickets_path(host_id), Some(&jwt(user)), json!({})).await
    }

    async fn browser_ticket(&self, user: &str, host_id: &str) -> (u16, Value) {
        self.post(&tickets_path(host_id), Some(&jwt(user)), json!({"channel": "browser"})).await
    }

    /// A ticket without an account: `body` names the device or the code.
    async fn device_ticket(&self, host_id: &str, body: Value) -> (u16, Value) {
        self.post(&tickets_path(host_id), None, body).await
    }
}

/// The next `Authorize` on a host's control connection, answered.
async fn answer_authorize(control: &mut Ws, allowed: bool) -> (Option<String>, Option<String>) {
    let ControlFromCloud::Authorize { id, device_pubkey, pairing_code_hash } = recv_json(control).await else {
        panic!("no authorize")
    };
    send_json(control, &ControlFromHost::Authorization { id, allowed }).await;
    (device_pubkey, pairing_code_hash)
}

/// A host stand-in: an id and an Ed25519 key.
struct FakeHost {
    host_id: String,
    key: SigningKey,
    static_pubkey: String,
}

fn random32() -> [u8; 32] {
    let mut b = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut b);
    b
}

impl FakeHost {
    fn new() -> Self {
        Self {
            host_id: uuid(),
            key: SigningKey::from_bytes(&random32()),
            static_pubkey: URL_SAFE_NO_PAD.encode(random32()),
        }
    }

    fn sign_pubkey(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.key.verifying_key().as_bytes())
    }

    fn enroll_request(&self, cloud: &TestCloud, token: &str) -> Value {
        let msg = enroll_message(&cloud.url, &self.host_id, &self.sign_pubkey(), &self.static_pubkey, token);
        json!({
            "enrollment_token": token,
            "host_id": self.host_id,
            "name": "Studio Mac",
            "sign_pubkey": self.sign_pubkey(),
            "static_pubkey": self.static_pubkey,
            "signature": URL_SAFE_NO_PAD.encode(self.key.sign(&msg).to_bytes()),
        })
    }

    async fn enroll(&self, cloud: &TestCloud, user: &str) {
        let token = cloud.enrollment_token(user).await;
        let (status, body) = cloud.post(ENROLL_PATH, None, self.enroll_request(cloud, &token)).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body, json!({"host_id": self.host_id, "user_id": user}));
    }

    /// Open and authenticate a control connection, as a host from before
    /// features.
    async fn control(&self, cloud: &TestCloud) -> Ws {
        self.control_with(cloud, vec![]).await
    }

    /// Open and authenticate a control connection, as a host that answers
    /// `Authorize`.
    async fn control_authorizing(&self, cloud: &TestCloud) -> Ws {
        self.control_with(cloud, vec![FEATURE_AUTHORIZE.into()]).await
    }

    async fn control_with(&self, cloud: &TestCloud, features: Vec<String>) -> Ws {
        let mut ws = cloud.ws(CONTROL_PATH).await;
        let ControlFromCloud::Challenge { nonce } = recv_json(&mut ws).await else { panic!("no challenge") };
        let sig = self.key.sign(&auth_message(&cloud.url, &self.host_id, &nonce));
        let auth = ControlFromHost::Auth {
            host_id: self.host_id.clone(),
            signature: URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            features,
        };
        send_json(&mut ws, &auth).await;
        assert_eq!(recv_json::<ControlFromCloud>(&mut ws).await, ControlFromCloud::Ready);
        ws
    }

    /// Answer the next dial on `control` with a relay socket.
    async fn answer(&self, cloud: &TestCloud, control: &mut Ws) -> Ws {
        let ControlFromCloud::Dial { rendezvous, token, .. } = recv_json(control).await else { panic!("no dial") };
        let mut ws = cloud.ws(RELAY_HOST_PATH).await;
        send_json(&mut ws, &RelayHello::Host { rendezvous, token }).await;
        ws
    }
}

fn uuid() -> String {
    let b = random32();
    URL_SAFE_NO_PAD.encode(&b[..16])
}

async fn send_json<T: serde::Serialize>(ws: &mut Ws, msg: &T) {
    ws.send(Message::Text(serde_json::to_string(msg).unwrap().into())).await.unwrap();
}

async fn recv_json<T: serde::de::DeserializeOwned>(ws: &mut Ws) -> T {
    loop {
        match tokio::time::timeout(WAIT, ws.next()).await.expect("a message within 5s") {
            Some(Ok(Message::Text(t))) => return serde_json::from_str(&t).unwrap(),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            other => panic!("expected a text message, got {other:?}"),
        }
    }
}

/// The close code the peer ends with.
async fn closed(ws: &mut Ws) -> Option<u16> {
    loop {
        match tokio::time::timeout(WAIT, ws.next()).await.expect("a close within 5s") {
            Some(Ok(Message::Close(frame))) => return frame.map(|f| u16::from(f.code)),
            Some(Ok(_)) => continue,
            Some(Err(_)) | None => return None,
        }
    }
}

async fn ready(ws: &mut Ws) {
    assert_eq!(recv_json::<RelayReady>(ws).await, RelayReady::Ready);
}

async fn binary(ws: &mut Ws) -> Vec<u8> {
    loop {
        match tokio::time::timeout(WAIT, ws.next()).await.expect("a message within 5s") {
            Some(Ok(Message::Binary(b))) => return b.to_vec(),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            other => panic!("expected a binary message, got {other:?}"),
        }
    }
}

/// A device relay socket that has presented a ticket.
async fn device(cloud: &TestCloud, ticket: &str) -> Ws {
    let mut ws = cloud.ws(RELAY_DEVICE_PATH).await;
    send_json(&mut ws, &RelayHello::Device { ticket: ticket.into() }).await;
    ws
}

async fn wait_until(what: &str, mut cond: impl AsyncFnMut() -> bool) {
    for _ in 0..100 {
        if cond().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out waiting for {what}");
}

// ─── enrollment ──────────────────────────────────────────────────────────

#[tokio::test]
async fn enrollment_needs_an_account_a_fresh_token_and_the_hosts_key() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();

    // Minting an enrollment token needs a valid account token.
    assert_eq!(cloud.post(ENROLLMENTS_PATH, None, json!({})).await.0, 401);
    assert_eq!(cloud.post(ENROLLMENTS_PATH, Some("garbage"), json!({})).await.0, 401);

    host.enroll(&cloud, "alice").await;
    let hosts = cloud.hosts("alice").await;
    assert_eq!(hosts.len(), 1);
    assert_eq!(
        (hosts[0].host_id.as_str(), hosts[0].name.as_deref(), hosts[0].online, &hosts[0].static_pubkey),
        (host.host_id.as_str(), Some("Studio Mac"), false, &host.static_pubkey)
    );
    assert!(cloud.hosts("bob").await.is_empty());

    // Tokens are single use.
    let token = cloud.enrollment_token("alice").await;
    let req = host.enroll_request(&cloud, &token);
    assert_eq!(cloud.post(ENROLL_PATH, None, req.clone()).await.0, 200);
    let (status, body) = cloud.post(ENROLL_PATH, None, req).await;
    assert_eq!((status, &body["error"]["code"]), (401, &json!("unauthenticated")));

    // The signature must be the host's, over this Cloud's origin and token.
    let token = cloud.enrollment_token("alice").await;
    let mut forged = host.enroll_request(&cloud, &token);
    forged["signature"] = json!(URL_SAFE_NO_PAD.encode(SigningKey::from_bytes(&random32()).sign(b"x").to_bytes()));
    assert_eq!(cloud.post(ENROLL_PATH, None, forged).await.0, 401);
    let token = cloud.enrollment_token("alice").await;
    let msg = enroll_message("https://other.example", &host.host_id, &host.sign_pubkey(), &host.static_pubkey, &token);
    let mut elsewhere = host.enroll_request(&cloud, &token);
    elsewhere["signature"] = json!(URL_SAFE_NO_PAD.encode(host.key.sign(&msg).to_bytes()));
    assert_eq!(cloud.post(ENROLL_PATH, None, elsewhere).await.0, 401);

    // A host id stays bound to its first key.
    let squatter = FakeHost { host_id: host.host_id.clone(), ..FakeHost::new() };
    let token = cloud.enrollment_token("mallory").await;
    let (status, body) = cloud.post(ENROLL_PATH, None, squatter.enroll_request(&cloud, &token)).await;
    assert_eq!((status, &body["error"]["code"]), (409, &json!("already_exists")));
    assert!(cloud.hosts("mallory").await.is_empty());

    // A host that already belongs to alice refuses bob's token.
    let token = cloud.enrollment_token("bob").await;
    let mut req = host.enroll_request(&cloud, &token);
    req["expected_user_id"] = json!("alice");
    let (status, body) = cloud.post(ENROLL_PATH, None, req).await;
    assert_eq!((status, &body["error"]["code"]), (409, &json!("host_owned")));
    assert_eq!(cloud.hosts("alice").await.len(), 1);

    // Malformed requests.
    let token = cloud.enrollment_token("alice").await;
    let mut bad = host.enroll_request(&cloud, &token);
    bad["host_id"] = json!("../etc");
    assert_eq!(cloud.post(ENROLL_PATH, None, bad).await.0, 400);
    assert_eq!(cloud.post(ENROLL_PATH, None, json!({"nope": 1})).await.0, 400);
}

#[tokio::test]
async fn enrollment_tokens_expire() {
    let cloud = TestCloud::start(Timing { enrollment_ttl: Duration::from_millis(200), ..fast() }).await;
    let host = FakeHost::new();
    let token = cloud.enrollment_token("alice").await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(cloud.post(ENROLL_PATH, None, host.enroll_request(&cloud, &token)).await.0, 401);
}

// ─── presence ────────────────────────────────────────────────────────────

#[tokio::test]
async fn hosts_authenticate_their_control_connection_with_their_key() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;

    // Not enrolled, and enrolled but signing with another key.
    for impostor in [FakeHost::new(), FakeHost { host_id: host.host_id.clone(), ..FakeHost::new() }] {
        let mut ws = cloud.ws(CONTROL_PATH).await;
        let ControlFromCloud::Challenge { nonce } = recv_json(&mut ws).await else { panic!() };
        let sig = impostor.key.sign(&auth_message(&cloud.url, &impostor.host_id, &nonce));
        let auth = ControlFromHost::Auth {
            host_id: impostor.host_id.clone(),
            signature: URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            features: vec![],
        };
        send_json(&mut ws, &auth).await;
        assert_eq!(closed(&mut ws).await, Some(CLOSE_UNAUTHENTICATED));
    }
    // A signature over another nonce (a replay) is refused.
    let mut ws = cloud.ws(CONTROL_PATH).await;
    let _: ControlFromCloud = recv_json(&mut ws).await;
    let sig = host.key.sign(&auth_message(&cloud.url, &host.host_id, "old-nonce"));
    let auth = ControlFromHost::Auth {
        host_id: host.host_id.clone(),
        signature: URL_SAFE_NO_PAD.encode(sig.to_bytes()),
        features: vec![],
    };
    send_json(&mut ws, &auth).await;
    assert_eq!(closed(&mut ws).await, Some(CLOSE_UNAUTHENTICATED));
    // Garbage instead of an answer.
    let mut ws = cloud.ws(CONTROL_PATH).await;
    let _: ControlFromCloud = recv_json(&mut ws).await;
    ws.send(Message::Text("{\"type\":\"heartbeat\"}".into())).await.unwrap();
    assert_eq!(closed(&mut ws).await, Some(CLOSE_PROTOCOL));
    assert!(!cloud.hosts("alice").await[0].online);

    let mut control = host.control(&cloud).await;
    let info = &cloud.hosts("alice").await[0];
    assert!(info.online && info.last_seen_at.is_some());
    send_json(&mut control, &ControlFromHost::Heartbeat).await;
    assert_eq!(recv_json::<ControlFromCloud>(&mut control).await, ControlFromCloud::HeartbeatAck);

    // The host closing takes it offline.
    control.close(None).await.unwrap();
    wait_until("offline", async || !cloud.hosts("alice").await[0].online).await;
}

#[tokio::test]
async fn a_newer_control_connection_replaces_the_old_one() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut first = host.control(&cloud).await;
    let mut second = host.control(&cloud).await;
    assert_eq!(closed(&mut first).await, Some(CLOSE_REPLACED));
    // The replaced connection going away leaves the host online.
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(cloud.hosts("alice").await[0].online);
    send_json(&mut second, &ControlFromHost::Heartbeat).await;
    assert_eq!(recv_json::<ControlFromCloud>(&mut second).await, ControlFromCloud::HeartbeatAck);
}

#[tokio::test]
async fn a_silent_host_goes_offline() {
    let cloud = TestCloud::start(Timing { presence_timeout: Duration::from_millis(400), ..fast() }).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;

    // Heartbeats keep it online past the timeout…
    for _ in 0..4 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        send_json(&mut control, &ControlFromHost::Heartbeat).await;
        assert_eq!(recv_json::<ControlFromCloud>(&mut control).await, ControlFromCloud::HeartbeatAck);
    }
    assert!(cloud.hosts("alice").await[0].online);
    // …silence ends it.
    assert_eq!(closed(&mut control).await, Some(1001));
    assert!(!cloud.hosts("alice").await[0].online);
    assert_eq!(cloud.ticket("alice", &host.host_id).await.1["error"]["code"], "host_offline");
}

// ─── tickets and relay ───────────────────────────────────────────────────

#[tokio::test]
async fn tickets_are_for_the_accounts_online_hosts() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;

    let (status, body) = cloud.ticket("alice", &host.host_id).await;
    assert_eq!((status, &body["error"]["code"]), (503, &json!("host_offline")));
    let _control = host.control(&cloud).await;
    for (user, id) in [("bob", host.host_id.as_str()), ("alice", "no-such-host")] {
        let (status, body) = cloud.ticket(user, id).await;
        assert_eq!((status, &body["error"]["code"]), (404, &json!("not_found")), "{user} {id}");
    }
    let forged = cloud.http.post(format!("{}{}", cloud.url, tickets_path(&host.host_id))).bearer_auth("nope");
    assert_eq!(forged.json(&json!({})).send().await.unwrap().status().as_u16(), 401);
    let (status, body) = cloud.ticket("alice", &host.host_id).await;
    assert_eq!(status, 200, "{body}");
    assert!(body["ticket"].as_str().unwrap().len() >= 43 && body["expires_at"].is_u64());
}

#[tokio::test]
async fn a_trusted_device_gets_a_ticket_billed_to_the_owner() {
    let store = usage::tests::Fake::with_limits(&["alice"], PlanLimits::default());
    let cloud = TestCloud::start_with(fast(), Limits::default(), Some(store)).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control_authorizing(&cloud).await;
    let key = URL_SAFE_NO_PAD.encode(random32());

    let ((status, body), asked) = tokio::join!(
        cloud.device_ticket(&host.host_id, json!({"device_pubkey": key})),
        answer_authorize(&mut control, true),
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(asked, (Some(key), None), "the host is asked about that key");
    assert_eq!(body["usage"]["plan"]["id"], "free", "the owner's plan comes with it");

    let mut dev = device(&cloud, body["ticket"].as_str().unwrap()).await;
    let mut relayed = host.answer(&cloud, &mut control).await;
    ready(&mut relayed).await;
    ready(&mut dev).await;
    dev.send(Message::Binary(vec![0; 10].into())).await.unwrap();
    binary(&mut relayed).await;
    let running = cloud.running.as_ref().unwrap();
    assert_eq!(running.usage.account("alice").unwrap().used(Channel::Control), 10, "counted for the owner");
}

#[tokio::test]
async fn a_pairing_device_asks_with_the_codes_hash() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control_authorizing(&cloud).await;
    let hash = URL_SAFE_NO_PAD.encode(random32());

    let ((status, body), asked) = tokio::join!(
        cloud.device_ticket(&host.host_id, json!({"pairing_code_hash": hash})),
        answer_authorize(&mut control, true),
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(asked, (None, Some(hash)));
    assert!(body.get("usage").is_some_and(|u| u["plan"].is_null()), "no plan without a store: {body}");
}

#[tokio::test]
async fn a_refused_device_gets_403_device_refused() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control_authorizing(&cloud).await;
    let key = URL_SAFE_NO_PAD.encode(random32());

    let ((status, body), _) = tokio::join!(
        cloud.device_ticket(&host.host_id, json!({"device_pubkey": key})),
        answer_authorize(&mut control, false),
    );
    assert_eq!((status, &body["error"]["code"]), (403, &json!("device_refused")));
}

#[tokio::test]
async fn an_unanswered_authorize_is_host_offline_not_refused() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control_authorizing(&cloud).await;
    let key = URL_SAFE_NO_PAD.encode(random32());

    let (status, body) = cloud.device_ticket(&host.host_id, json!({"device_pubkey": key})).await;
    assert_eq!((status, &body["error"]["code"]), (503, &json!("host_offline")));
    // A late answer is ignored, and the connection carries on.
    let ControlFromCloud::Authorize { id, .. } = recv_json(&mut control).await else { panic!("no authorize") };
    send_json(&mut control, &ControlFromHost::Authorization { id, allowed: true }).await;
    send_json(&mut control, &ControlFromHost::Heartbeat).await;
    assert_eq!(recv_json::<ControlFromCloud>(&mut control).await, ControlFromCloud::HeartbeatAck);
}

#[tokio::test]
async fn an_old_host_gets_409_host_outdated() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let _control = host.control(&cloud).await;
    let key = URL_SAFE_NO_PAD.encode(random32());

    let (status, body) = cloud.device_ticket(&host.host_id, json!({"device_pubkey": key})).await;
    assert_eq!((status, &body["error"]["code"]), (409, &json!("host_outdated")));
}

#[tokio::test]
async fn a_device_ticket_names_exactly_one_well_formed_ask() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let _control = host.control_authorizing(&cloud).await;
    let key = URL_SAFE_NO_PAD.encode(random32());

    for body in [
        json!({}),
        json!({"device_pubkey": key, "pairing_code_hash": key}),
        json!({"device_pubkey": "not-a-key"}),
        json!({"pairing_code_hash": "short"}),
    ] {
        let (status, reply) = cloud.device_ticket(&host.host_id, body.clone()).await;
        assert_eq!((status, &reply["error"]["code"]), (400, &json!("invalid_request")), "{body}");
    }
}

#[tokio::test]
async fn a_device_ticket_for_an_unknown_or_offline_host() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let ask = json!({"device_pubkey": URL_SAFE_NO_PAD.encode(random32())});

    let (status, body) = cloud.device_ticket(&host.host_id, ask.clone()).await;
    assert_eq!((status, &body["error"]["code"]), (503, &json!("host_offline")));
    let (status, body) = cloud.device_ticket(&uuid(), ask).await;
    assert_eq!((status, &body["error"]["code"]), (404, &json!("not_found")));
}

#[tokio::test]
async fn the_relay_joins_device_and_host_and_moves_opaque_bytes() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;

    let ticket = cloud.ticket("alice", &host.host_id).await.1["ticket"].as_str().unwrap().to_string();
    let mut dev = device(&cloud, &ticket).await;
    let mut relayed = host.answer(&cloud, &mut control).await;
    ready(&mut relayed).await;
    ready(&mut dev).await;

    let up: Vec<u8> = (0..=255u8).cycle().take(70_000).collect();
    dev.send(Message::Binary(up.clone().into())).await.unwrap();
    assert_eq!(binary(&mut relayed).await, up);
    relayed.send(Message::Binary(vec![9, 8, 7].into())).await.unwrap();
    assert_eq!(binary(&mut dev).await, [9, 8, 7]);
    // Heartbeats carry on beside the relay.
    send_json(&mut control, &ControlFromHost::Heartbeat).await;
    assert_eq!(recv_json::<ControlFromCloud>(&mut control).await, ControlFromCloud::HeartbeatAck);

    let taps = cloud.taps.lock().unwrap().clone();
    assert_eq!(taps, [(Direction::DeviceToHost, up), (Direction::HostToDevice, vec![9, 8, 7])]);

    // Either side closing closes the other.
    dev.close(None).await.unwrap();
    assert_eq!(closed(&mut relayed).await, Some(1000));

    // The ticket was single use.
    let mut again = device(&cloud, &ticket).await;
    assert_eq!(closed(&mut again).await, Some(CLOSE_UNAUTHENTICATED));
}

#[tokio::test]
async fn relayed_bytes_count_against_the_devices_account_both_ways() {
    let store = usage::tests::Fake::with_limits(&["alice"], PlanLimits::default());
    let mut cloud = TestCloud::start_with(fast(), Limits::default(), Some(store.clone())).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;

    let ticket = cloud.ticket("alice", &host.host_id).await.1["ticket"].as_str().unwrap().to_string();
    let mut dev = device(&cloud, &ticket).await;
    let mut relayed = host.answer(&cloud, &mut control).await;
    ready(&mut relayed).await;
    ready(&mut dev).await;
    dev.send(Message::Binary(vec![0; 1000].into())).await.unwrap();
    binary(&mut relayed).await;
    relayed.send(Message::Binary(vec![0; 24].into())).await.unwrap();
    binary(&mut dev).await;

    let running = cloud.running.as_ref().unwrap();
    running.usage.sync().await;
    assert_eq!(store.stored("alice", Channel::Control), 1024);
    assert_eq!(running.usage.account("alice").unwrap().used(Channel::Control), 1024);

    // Bytes after the last sync are sent when the Cloud stops.
    relayed.send(Message::Binary(vec![0; 6].into())).await.unwrap();
    binary(&mut dev).await;
    cloud.stop().await;
    assert_eq!(store.stored("alice", Channel::Control), 1030);
}

#[tokio::test]
async fn tickets_name_their_channel_and_the_dial_carries_it() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;

    // Clients before relay channels send no body: control.
    let res = cloud.http.post(format!("{}{}", cloud.url, tickets_path(&host.host_id))).bearer_auth(jwt("alice"));
    let res = res.send().await.unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let ticket = res.json::<Value>().await.unwrap()["ticket"].as_str().unwrap().to_string();
    let _dev = device(&cloud, &ticket).await;
    let dial: ControlFromCloud = recv_json(&mut control).await;
    assert!(matches!(dial, ControlFromCloud::Dial { channel: Channel::Control, .. }), "{dial:?}");

    let ticket = cloud.browser_ticket("alice", &host.host_id).await.1["ticket"].as_str().unwrap().to_string();
    let _dev = device(&cloud, &ticket).await;
    let dial: ControlFromCloud = recv_json(&mut control).await;
    assert!(matches!(dial, ControlFromCloud::Dial { channel: Channel::Browser, .. }), "{dial:?}");

    let bad = cloud.post(&tickets_path(&host.host_id), Some(&jwt("alice")), json!({"channel": "video"})).await;
    assert_eq!(bad.0, 400, "{}", bad.1);
}

#[tokio::test]
async fn plan_limits_refuse_tickets_and_close_open_relays() {
    let limits = PlanLimits { browser: Some(100), total: Some(1000), control_rate: None };
    let store = usage::tests::Fake::with_limits(&["alice"], limits);
    let cloud = TestCloud::start_with(fast(), Limits::default(), Some(store)).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;
    let open = async |control: &mut Ws, ticket: Value| {
        let mut dev = device(&cloud, ticket["ticket"].as_str().unwrap()).await;
        let mut relayed = host.answer(&cloud, control).await;
        ready(&mut relayed).await;
        ready(&mut dev).await;
        (dev, relayed)
    };

    // A browser relay runs to the browser limit, then both ends close.
    let (mut dev, mut relayed) = open(&mut control, cloud.browser_ticket("alice", &host.host_id).await.1).await;
    dev.send(Message::Binary(vec![0; 100].into())).await.unwrap();
    binary(&mut relayed).await;
    dev.send(Message::Binary(vec![0; 1].into())).await.unwrap();
    assert_eq!(closed(&mut dev).await, Some(CLOSE_QUOTA_EXCEEDED));
    assert_eq!(closed(&mut relayed).await, Some(CLOSE_QUOTA_EXCEEDED));

    let (status, body) = cloud.browser_ticket("alice", &host.host_id).await;
    assert_eq!(status, 429, "{body}");
    let error = &body["error"];
    assert_eq!(error["code"], "relay_quota_exceeded");
    assert_eq!(error["channel"], "browser");
    assert_eq!(error["plan"], "free");
    assert_eq!((error["used_bytes"].as_u64(), error["limit_bytes"].as_u64()), (Some(100), Some(100)));
    assert!(error["resets_at"].as_u64().unwrap() > crate::hub::unix_now());

    // Control still works up to the total, then stops too.
    let (mut dev, mut relayed) = open(&mut control, cloud.ticket("alice", &host.host_id).await.1).await;
    relayed.send(Message::Binary(vec![0; 900].into())).await.unwrap();
    binary(&mut dev).await;
    relayed.send(Message::Binary(vec![0; 1].into())).await.unwrap();
    assert_eq!(closed(&mut dev).await, Some(CLOSE_QUOTA_EXCEEDED));
    for (status, body) in [cloud.ticket("alice", &host.host_id).await, cloud.browser_ticket("alice", &host.host_id).await] {
        assert_eq!(status, 429, "{body}");
        assert_eq!(body["error"]["channel"], "total");
        assert_eq!(body["error"]["used_bytes"], 1000);
    }
}

#[tokio::test]
async fn control_relays_slow_to_the_plans_speed_cap_after_a_burst() {
    let limits = PlanLimits { control_rate: Some(1024 * 1024), ..Default::default() };
    let store = usage::tests::Fake::with_limits(&["alice"], limits);
    let cloud = TestCloud::start_with(fast(), Limits::default(), Some(store)).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;

    // The burst plus half a second at 1 MiB/s, in 64 KiB messages.
    let chunks = (usage::CONTROL_BURST as usize + 512 * 1024) / (64 * 1024);
    let mut timed = async |ticket: Value| {
        let mut dev = device(&cloud, ticket["ticket"].as_str().unwrap()).await;
        let mut relayed = host.answer(&cloud, &mut control).await;
        ready(&mut relayed).await;
        ready(&mut dev).await;
        let started = std::time::Instant::now();
        for _ in 0..chunks {
            dev.send(Message::Binary(vec![0; 64 * 1024].into())).await.unwrap();
            binary(&mut relayed).await;
        }
        started.elapsed()
    };
    let held = timed(cloud.ticket("alice", &host.host_id).await.1).await;
    assert!(held >= Duration::from_millis(400), "control was not held: {held:?}");
    let browser = timed(cloud.browser_ticket("alice", &host.host_id).await.1).await;
    assert!(browser < held, "the browser channel has no speed cap: {browser:?} vs {held:?}");
}

#[tokio::test]
async fn usage_reports_the_plan_and_this_periods_bytes() {
    let limits = PlanLimits { browser: Some(5000), total: Some(10000), control_rate: None };
    let store = usage::tests::Fake::with_limits(&["alice"], limits);
    let cloud = TestCloud::start_with(fast(), Limits::default(), Some(store)).await;
    assert_eq!(cloud.get(USAGE_PATH, None).await.0, 401);

    let (status, body) = cloud.get(USAGE_PATH, Some(&jwt("alice"))).await;
    assert_eq!(status, 200, "{body}");
    let usage: UsageResponse = serde_json::from_value(body.clone()).unwrap();
    assert_eq!(usage.plan, Some(PlanInfo { id: "free".into(), name: "Free".into() }));
    let period = usage.period.unwrap();
    assert!(period.resets_at > crate::hub::unix_now());
    assert_eq!(period.channels.browser, ChannelUsage { used: 0, limit: Some(5000) });
    assert_eq!(period.channels.total, ChannelUsage { used: 0, limit: Some(10000) });
    assert_eq!(body["channels"]["total"]["limit"], 10000, "flat, as documented: {body}");

    // Bytes not yet synced count too.
    let usage = cloud.running.as_ref().unwrap().usage.clone();
    usage.add("alice", Channel::Browser, 300);
    usage.add("alice", Channel::Control, 20);
    let (_, body) = cloud.get(USAGE_PATH, Some(&jwt("alice"))).await;
    assert_eq!((body["channels"]["browser"]["used"].as_u64(), body["channels"]["total"]["used"].as_u64()), (Some(300), Some(320)));

    // An account the store does not know has no plan and no limits.
    let (status, body) = cloud.get(USAGE_PATH, Some(&jwt("bob"))).await;
    assert_eq!((status, body), (200, json!({"plan": null})));
}

// ─── account deletion ────────────────────────────────────────────────────

#[tokio::test]
async fn deleting_the_account_removes_its_hosts_and_closes_them() {
    let store = usage::tests::Fake::knowing(&["alice", "bob"]);
    let cloud = TestCloud::start_with(fast(), Limits::default(), Some(store.clone())).await;
    let (mine, theirs) = (FakeHost::new(), FakeHost::new());
    mine.enroll(&cloud, "alice").await;
    theirs.enroll(&cloud, "bob").await;
    let mut control = mine.control(&cloud).await;
    let usage = cloud.running.as_ref().unwrap().usage.clone();
    usage.add("alice", Channel::Control, 20);

    let (status, body) = cloud.delete(ACCOUNT_PATH, Some(&jwt("alice"))).await;
    assert_eq!(status, 204, "{body}");
    assert_eq!(store.deleted(), ["alice"]);
    assert!(cloud.hosts("alice").await.is_empty());
    assert_eq!(cloud.hosts("bob").await.len(), 1, "another account keeps its hosts");
    assert_eq!(closed(&mut control).await, Some(CLOSE_UNAUTHENTICATED));
    assert_eq!(usage.account("alice"), None, "its unsynced bytes are forgotten");

    // The host can no longer come online.
    let mut ws = cloud.ws(CONTROL_PATH).await;
    let ControlFromCloud::Challenge { nonce } = recv_json(&mut ws).await else { panic!("no challenge") };
    let sig = mine.key.sign(&auth_message(&cloud.url, &mine.host_id, &nonce));
    let auth = ControlFromHost::Auth {
        host_id: mine.host_id.clone(),
        signature: URL_SAFE_NO_PAD.encode(sig.to_bytes()),
        features: vec![],
    };
    send_json(&mut ws, &auth).await;
    assert_eq!(closed(&mut ws).await, Some(CLOSE_UNAUTHENTICATED));
}

#[tokio::test]
async fn deleting_the_account_needs_a_token_and_a_store() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    assert_eq!(cloud.delete(ACCOUNT_PATH, None).await.0, 401);

    let (status, body) = cloud.delete(ACCOUNT_PATH, Some(&jwt("alice"))).await;
    assert_eq!((status, &body["error"]["code"]), (503, &json!("account_deletion_unavailable")), "{body}");
    assert_eq!(cloud.hosts("alice").await.len(), 1, "nothing removed");
}

#[tokio::test]
async fn a_failed_deletion_can_be_asked_again() {
    let store = usage::tests::Fake::knowing(&["alice"]);
    let cloud = TestCloud::start_with(fast(), Limits::default(), Some(store.clone())).await;
    FakeHost::new().enroll(&cloud, "alice").await;

    store.set_down(true);
    assert_eq!(cloud.delete(ACCOUNT_PATH, Some(&jwt("alice"))).await.0, 500);
    assert!(store.deleted().is_empty());

    store.set_down(false);
    assert_eq!(cloud.delete(ACCOUNT_PATH, Some(&jwt("alice"))).await.0, 204);
    assert_eq!(cloud.delete(ACCOUNT_PATH, Some(&jwt("alice"))).await.0, 204, "already gone");
    assert_eq!(store.deleted(), ["alice"]);
    assert!(cloud.hosts("alice").await.is_empty());
}

#[tokio::test]
async fn relay_failures_are_explicit() {
    let cloud = TestCloud::start(Timing { ticket_ttl: Duration::from_millis(300), ..fast() }).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;
    let ticket = async || cloud.ticket("alice", &host.host_id).await.1["ticket"].as_str().unwrap().to_string();

    // Unknown and expired tickets.
    let mut ws = device(&cloud, "not-a-ticket").await;
    assert_eq!(closed(&mut ws).await, Some(CLOSE_UNAUTHENTICATED));
    let stale = ticket().await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let mut ws = device(&cloud, &stale).await;
    assert_eq!(closed(&mut ws).await, Some(CLOSE_UNAUTHENTICATED));

    // The host never dials back: host_offline, and the dial is dead.
    let mut ws = device(&cloud, &ticket().await).await;
    let ControlFromCloud::Dial { rendezvous, token, .. } = recv_json(&mut control).await else { panic!() };
    assert_eq!(closed(&mut ws).await, Some(CLOSE_HOST_OFFLINE));
    let mut late = cloud.ws(RELAY_HOST_PATH).await;
    send_json(&mut late, &RelayHello::Host { rendezvous, token }).await;
    assert_eq!(closed(&mut late).await, Some(CLOSE_UNAUTHENTICATED));

    // A host socket with the wrong token is refused, and burns the dial.
    let mut ws = device(&cloud, &ticket().await).await;
    let ControlFromCloud::Dial { rendezvous, token, .. } = recv_json(&mut control).await else { panic!() };
    let mut wrong = cloud.ws(RELAY_HOST_PATH).await;
    send_json(&mut wrong, &RelayHello::Host { rendezvous: rendezvous.clone(), token: "guess".into() }).await;
    assert_eq!(closed(&mut wrong).await, Some(CLOSE_UNAUTHENTICATED));
    let mut right = cloud.ws(RELAY_HOST_PATH).await;
    send_json(&mut right, &RelayHello::Host { rendezvous, token }).await;
    assert_eq!(closed(&mut right).await, Some(CLOSE_UNAUTHENTICATED));
    assert_eq!(closed(&mut ws).await, Some(CLOSE_HOST_OFFLINE));

    // A host that is not connected.
    let t = ticket().await;
    control.close(None).await.unwrap();
    wait_until("offline", async || !cloud.hosts("alice").await[0].online).await;
    let mut ws = device(&cloud, &t).await;
    assert_eq!(closed(&mut ws).await, Some(CLOSE_HOST_OFFLINE));

    // Hello messages must be the right shape.
    let mut ws = cloud.ws(RELAY_DEVICE_PATH).await;
    ws.send(Message::Binary(vec![1, 2, 3].into())).await.unwrap();
    assert_eq!(closed(&mut ws).await, Some(CLOSE_PROTOCOL));
    let mut ws = cloud.ws(RELAY_HOST_PATH).await;
    send_json(&mut ws, &RelayHello::Device { ticket: "x".into() }).await;
    assert_eq!(closed(&mut ws).await, Some(CLOSE_PROTOCOL));
}

#[tokio::test]
async fn relayed_messages_are_binary_and_bounded() {
    let cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;

    let open = async |control: &mut Ws| {
        let ticket = cloud.ticket("alice", &host.host_id).await.1["ticket"].as_str().unwrap().to_string();
        let mut dev = device(&cloud, &ticket).await;
        let mut relayed = host.answer(&cloud, control).await;
        ready(&mut relayed).await;
        ready(&mut dev).await;
        (dev, relayed)
    };

    // Text after the handshake is a protocol violation.
    let (mut dev, mut relayed) = open(&mut control).await;
    dev.send(Message::Text("{\"op\":\"files.read\"}".into())).await.unwrap();
    assert_eq!(closed(&mut relayed).await, Some(CLOSE_PROTOCOL));

    // Oversized messages end the relay.
    let (mut dev, mut relayed) = open(&mut control).await;
    let _ = dev.send(Message::Binary(vec![0u8; MAX_RELAY_MESSAGE + 1].into())).await;
    assert_eq!(closed(&mut relayed).await, Some(1000));
    assert!(cloud.taps.lock().unwrap().iter().all(|(_, b)| b.len() <= MAX_RELAY_MESSAGE));
}

// ─── restart ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn a_restart_keeps_the_registry_and_drops_everything_live() {
    let mut cloud = TestCloud::start(fast()).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;
    let ticket = cloud.ticket("alice", &host.host_id).await.1["ticket"].as_str().unwrap().to_string();
    let spare = cloud.ticket("alice", &host.host_id).await.1["ticket"].as_str().unwrap().to_string();
    let mut dev = device(&cloud, &ticket).await;
    let mut relayed = host.answer(&cloud, &mut control).await;
    ready(&mut relayed).await;
    ready(&mut dev).await;

    cloud.stop().await;
    assert_eq!(closed(&mut control).await, Some(1012));
    assert!(matches!(closed(&mut dev).await, None | Some(1000)));
    assert!(tokio_tungstenite::connect_async(ws_url(&cloud.url, CONTROL_PATH)).await.is_err());

    cloud.restart(fast()).await;
    // Enrollment survived; presence and tickets did not.
    let hosts = cloud.hosts("alice").await;
    assert_eq!((hosts.len(), hosts[0].online), (1, false));
    let _control = host.control(&cloud).await;
    assert!(cloud.hosts("alice").await[0].online);
    let mut ws = device(&cloud, &spare).await;
    assert_eq!(closed(&mut ws).await, Some(CLOSE_UNAUTHENTICATED));
}

// ─── surface ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn nothing_but_the_cloud_api_is_served() {
    let cloud = TestCloud::start(fast()).await;
    for path in ["/api/list_folders", "/zwiim/v1/host.hello", "/v1/hosts/x/files", "/"] {
        assert_eq!(cloud.post(path, Some(&jwt("alice")), json!({})).await.0, 404, "{path}");
        assert_eq!(cloud.get(path, Some(&jwt("alice"))).await.0, 404, "{path}");
    }
    let res = cloud.http.get(format!("{}/healthz", cloud.url)).send().await.unwrap();
    assert_eq!(res.text().await.unwrap(), "ok");
    // Bodies are bounded.
    let big = json!({"enrollment_token": "x".repeat(32 * 1024)});
    assert_eq!(cloud.post(ENROLL_PATH, None, big).await.0, 413);
}

#[tokio::test]
async fn plain_http_is_for_loopback_only() {
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::TcpListener::bind("0.0.0.0:0").await.unwrap();
    let cfg = config("https://cloud.example", dir.path(), fast(), &Taps::default());
    assert!(serve::start(cfg, listener, None).is_err());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let cfg = config("http://cloud.example", dir.path(), fast(), &Taps::default());
    assert!(serve::start(cfg, listener, None).is_err(), "a public http URL is refused");
}

/// A CA and a `localhost` server certificate it issued.
pub(crate) fn test_pki() -> (String, String, String) {
    use rcgen::{BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa, KeyPair, KeyUsagePurpose};
    let ca_key = KeyPair::generate().unwrap();
    let mut ca = CertificateParams::new(Vec::<String>::new()).unwrap();
    ca.distinguished_name.push(DnType::CommonName, "Zwiim Test CA");
    ca.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    ca.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    let ca_cert = ca.self_signed(&ca_key).unwrap();
    let leaf_key = KeyPair::generate().unwrap();
    let mut leaf = CertificateParams::new(vec!["localhost".to_string()]).unwrap();
    leaf.distinguished_name.push(DnType::CommonName, "localhost");
    leaf.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    // Around today, so the test never expires. macOS refuses a server
    // certificate that lasts more than 825 days.
    let (now, day) = (std::time::SystemTime::now(), Duration::from_secs(24 * 60 * 60));
    leaf.not_before = (now - day).into();
    leaf.not_after = (now + 365 * day).into();
    let leaf_cert = leaf.signed_by(&leaf_key, &ca_cert, &ca_key).unwrap();
    (ca_cert.pem(), leaf_cert.pem(), leaf_key.serialize_pem())
}

#[tokio::test]
async fn tls_serves_https_and_wss() {
    let (ca, cert, key) = test_pki();
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let url = format!("https://localhost:{port}");
    let tls = serve::tls_config(cert.as_bytes(), key.as_bytes()).unwrap();
    let running = serve::start(config(&url, dir.path(), fast(), &Taps::default()), listener, Some(tls)).unwrap();

    let http = reqwest::Client::builder()
        .add_root_certificate(reqwest::Certificate::from_pem(ca.as_bytes()).unwrap())
        .build()
        .unwrap();
    assert_eq!(http.get(format!("{url}/healthz")).send().await.unwrap().text().await.unwrap(), "ok");
    // Untrusted without the CA.
    assert!(reqwest::get(format!("{url}/healthz")).await.is_err());

    let ca = native_tls::Certificate::from_pem(ca.as_bytes()).unwrap();
    let connector = native_tls::TlsConnector::builder().add_root_certificate(ca).build().unwrap();
    let (mut ws, _) = tokio_tungstenite::connect_async_tls_with_config(
        ws_url(&url, CONTROL_PATH),
        None,
        false,
        Some(tokio_tungstenite::Connector::NativeTls(connector)),
    )
    .await
    .unwrap();
    let ControlFromCloud::Challenge { nonce } = recv_json(&mut ws).await else { panic!() };
    assert!(!nonce.is_empty());
    running.stop().await;
}

// ─── limits ──────────────────────────────────────────────────────────────

#[tokio::test]
async fn relays_beyond_the_limit_are_refused_until_one_ends() {
    let cloud = TestCloud::start_limited(fast(), Limits { max_relays: 1, ..Limits::default() }).await;
    let host = FakeHost::new();
    host.enroll(&cloud, "alice").await;
    let mut control = host.control(&cloud).await;

    let ticket = |body: Value| body["ticket"].as_str().unwrap().to_string();
    let mut first = device(&cloud, &ticket(cloud.ticket("alice", &host.host_id).await.1)).await;
    let mut first_host = host.answer(&cloud, &mut control).await;
    ready(&mut first).await;
    ready(&mut first_host).await;

    // A second relay while the first is open: "try again later".
    let mut second = device(&cloud, &ticket(cloud.ticket("alice", &host.host_id).await.1)).await;
    assert_eq!(closed(&mut second).await, Some(1013));

    // The first ends; its slot is free again.
    first.close(None).await.unwrap();
    assert!(closed(&mut first_host).await.is_some());
    let mut third = None;
    for _ in 0..50 {
        let mut ws = device(&cloud, &ticket(cloud.ticket("alice", &host.host_id).await.1)).await;
        match tokio::time::timeout(Duration::from_millis(300), recv_json::<ControlFromCloud>(&mut control)).await {
            Ok(ControlFromCloud::Dial { rendezvous, token, .. }) => {
                let mut host_ws = cloud.ws(RELAY_HOST_PATH).await;
                send_json(&mut host_ws, &RelayHello::Host { rendezvous, token }).await;
                ready(&mut ws).await;
                third = Some((ws, host_ws));
                break;
            }
            _ => assert_eq!(closed(&mut ws).await, Some(1013)),
        }
    }
    assert!(third.is_some(), "a relay after the first ended");
}

#[tokio::test]
async fn connections_beyond_the_limit_are_closed_on_arrival() {
    let cloud = TestCloud::start_limited(fast(), Limits { max_connections: 2, ..Limits::default() }).await;
    let health = || async {
        reqwest::Client::new().get(format!("{}/healthz", cloud.url)).send().await.map(|r| r.status().as_u16())
    };
    // Two idle sockets hold both slots.
    let mut a = cloud.ws(CONTROL_PATH).await;
    let _b = cloud.ws(CONTROL_PATH).await;
    assert!(health().await.is_err());
    // One goes away: new connections are served again.
    a.close(None).await.unwrap();
    drop(a);
    wait_until("a free slot", async || health().await.is_ok_and(|s| s == 200)).await;
}

#[tokio::test]
async fn an_account_over_its_request_rate_gets_a_429_and_others_do_not() {
    let cloud = TestCloud::start_limited(fast(), Limits { max_requests_per_account: 2, ..Limits::default() }).await;
    assert_eq!(cloud.get(HOSTS_PATH, Some(&jwt("alice"))).await.0, 200);
    assert_eq!(cloud.get(HOSTS_PATH, Some(&jwt("alice"))).await.0, 200);
    let (status, body) = cloud.get(HOSTS_PATH, Some(&jwt("alice"))).await;
    assert_eq!(status, 429);
    assert_eq!(body["error"]["code"], "rate_limited");
    assert_eq!(cloud.get(HOSTS_PATH, Some(&jwt("bob"))).await.0, 200);
}

#[tokio::test]
async fn requests_without_an_account_are_limited_per_address() {
    let limits = Limits { max_device_requests_per_ip: 2, ..Limits::default() };
    let mut cloud = TestCloud::start_limited(fast(), limits).await;
    // The test client connects over loopback, which is not limited as one
    // client; the configured header names who asks instead.
    let header = HeaderName::from_static("cf-connecting-ip");
    cloud.restart_with_header(header.clone(), limits).await;
    let ask = |ip: &'static str| {
        cloud
            .http
            .post(format!("{}{}", cloud.url, tickets_path(&uuid())))
            .header(header.clone(), ip)
            .json(&json!({"device_pubkey": URL_SAFE_NO_PAD.encode(random32())}))
            .send()
    };
    assert_eq!(ask("192.0.2.7").await.unwrap().status().as_u16(), 404);
    assert_eq!(ask("192.0.2.7").await.unwrap().status().as_u16(), 404);
    assert_eq!(ask("192.0.2.7").await.unwrap().status().as_u16(), 429);
    assert_eq!(ask("192.0.2.8").await.unwrap().status().as_u16(), 404, "another address is not limited");
}

#[tokio::test]
async fn presence_lists_only_enrolled_hosts_without_an_account() {
    let cloud = TestCloud::start(fast()).await;
    let (on, off) = (FakeHost::new(), FakeHost::new());
    on.enroll(&cloud, "alice").await;
    off.enroll(&cloud, "bob").await;
    let _control = on.control(&cloud).await;

    let ids = json!({"host_ids": [off.host_id, "not a host id", uuid(), on.host_id]});
    let (status, body) = cloud.post(PRESENCE_PATH, None, ids).await;
    assert_eq!(status, 200, "{body}");
    let hosts: Vec<HostInfo> = serde_json::from_value(body).unwrap();
    let seen: Vec<_> = hosts.iter().map(|h| (h.host_id.as_str(), h.online, h.name.as_deref())).collect();
    assert_eq!(seen, [(off.host_id.as_str(), false, Some("Studio Mac")), (on.host_id.as_str(), true, Some("Studio Mac"))]);
}

#[tokio::test]
async fn presence_answers_at_most_32_hosts() {
    let cloud = TestCloud::start(fast()).await;
    let ids: Vec<String> = (0..=MAX_PRESENCE_HOSTS).map(|_| uuid()).collect();
    let (status, body) = cloud.post(PRESENCE_PATH, None, json!({"host_ids": ids})).await;
    assert_eq!((status, &body["error"]["code"]), (400, &json!("invalid_request")));
}
