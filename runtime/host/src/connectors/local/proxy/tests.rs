//! The proxy against local TCP listeners and a resolver that answers what the
//! test says. Nothing here touches the internet.

use std::collections::HashMap;
use std::net::IpAddr;
use std::time::Duration;

use async_trait::async_trait;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::connectors::egress::NetworkClass;

/// Answers only the names it was given.
struct FixedResolver(HashMap<&'static str, Vec<IpAddr>>);

#[async_trait]
impl Resolver for FixedResolver {
    async fn lookup(&self, host: &str) -> io::Result<Vec<IpAddr>> {
        self.0
            .get(host)
            .cloned()
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown name"))
    }
}

fn resolver(answers: &[(&'static str, &[&str])]) -> Arc<dyn Resolver> {
    let map = answers
        .iter()
        .map(|(host, ips)| (*host, ips.iter().map(|ip| ip.parse().unwrap()).collect()))
        .collect();
    Arc::new(FixedResolver(map))
}

fn public(origin: &str) -> EndpointRule {
    EndpointRule::new(origin, false, NetworkClass::Public).unwrap()
}

fn local(origin: &str) -> EndpointRule {
    EndpointRule::new(origin, false, NetworkClass::Local).unwrap()
}

type Blocked = Arc<Mutex<Vec<(String, String)>>>;

async fn start(resolver: Arc<dyn Resolver>) -> (Arc<EgressProxy>, Blocked) {
    start_idle(resolver, IDLE_TUNNEL).await
}

async fn start_idle(resolver: Arc<dyn Resolver>, idle: Duration) -> (Arc<EgressProxy>, Blocked) {
    let blocked = Blocked::default();
    let seen = blocked.clone();
    let on_blocked: OnBlocked = Arc::new(move |connector, origin| {
        seen.lock()
            .unwrap()
            .push((connector.to_string(), origin.to_string()));
    });
    let proxy = EgressProxy::start_with(resolver, on_blocked, idle)
        .await
        .unwrap();
    (proxy, blocked)
}

fn rules(rules: Vec<EndpointRule>) -> RulesFn {
    Arc::new(move || rules.clone())
}

/// The token inside a lease's proxy URL.
fn token(lease: &ProxyLease) -> String {
    lease
        .proxy_url()
        .split(['@', ':'])
        .nth(2)
        .unwrap()
        .to_string()
}

fn basic(token: &str) -> String {
    format!("Basic {}", STANDARD.encode(format!("zwiim:{token}")))
}

/// A TCP server that echoes every byte back. Returns its port.
async fn echo_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                while let Ok(n) = stream.read(&mut buf).await {
                    if n == 0 || stream.write_all(&buf[..n]).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    port
}

/// Sends `head` to the proxy and reads the response head, which ends at the
/// first blank line. The connection stays open for a tunnel.
async fn send(proxy: &EgressProxy, head: &str) -> (TcpStream, String) {
    send_to(proxy.port(), head).await
}

/// [`send`] to `port`.
async fn send_to(port: u16, head: &str) -> (TcpStream, String) {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .await
        .unwrap();
    stream.write_all(head.as_bytes()).await.unwrap();
    let mut response = Vec::new();
    while !response.ends_with(b"\r\n\r\n") {
        let mut byte = [0u8; 1];
        if stream.read(&mut byte).await.unwrap() == 0 {
            break;
        }
        response.push(byte[0]);
    }
    (stream, String::from_utf8(response).unwrap())
}

fn connect_request(target: &str, auth: Option<&str>) -> String {
    let auth = auth
        .map(|value| format!("Proxy-Authorization: {value}\r\n"))
        .unwrap_or_default();
    format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n{auth}\r\n")
}

fn status(head: &str) -> &str {
    head.split(' ').nth(1).unwrap()
}

#[tokio::test]
async fn unknown_token_gets_407() {
    let (proxy, blocked) = start(resolver(&[])).await;
    let lease = proxy.lease("c1", rules(vec![local("https://127.0.0.1:9")]));
    let target = "127.0.0.1:9";

    let (_, head) = send(&proxy, &connect_request(target, None)).await;
    assert_eq!(status(&head), "407", "{head}");
    assert!(
        head.contains(r#"proxy-authenticate: Basic realm="zwiim""#),
        "{head}"
    );

    let (_, head) = send(&proxy, &connect_request(target, Some(&basic("wrong")))).await;
    assert_eq!(status(&head), "407", "{head}");

    let (_, head) = send(&proxy, &connect_request(target, Some("Bearer abc"))).await;
    assert_eq!(status(&head), "407", "{head}");

    // The real token gets past authentication (the connection then fails
    // because nothing listens on port 9).
    let (_, head) = send(
        &proxy,
        &connect_request(target, Some(&basic(&token(&lease)))),
    )
    .await;
    assert_ne!(status(&head), "407", "{head}");
    assert!(blocked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn allowed_origin_tunnels_bytes() {
    let port = echo_server().await;
    let (proxy, _) = start(resolver(&[("svc.test", &["127.0.0.1"])])).await;
    let origin = format!("https://svc.test:{port}");
    let lease = proxy.lease("c1", rules(vec![local(&origin)]));

    let request = connect_request(&format!("svc.test:{port}"), Some(&basic(&token(&lease))));
    let (mut stream, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "200", "{head}");

    stream.write_all(b"hello through the tunnel").await.unwrap();
    let mut echoed = [0u8; 24];
    stream.read_exact(&mut echoed).await.unwrap();
    assert_eq!(&echoed, b"hello through the tunnel");
}

/// Node tunnels a plain `http://` fetch through `CONNECT`, so a `local` rule
/// for an `http` origin has to match one.
#[tokio::test]
async fn connect_matches_an_http_rule_when_it_is_local() {
    let port = echo_server().await;
    let (proxy, blocked) = start(resolver(&[("svc.test", &["127.0.0.1"])])).await;
    let lease = proxy.lease("c1", rules(vec![local(&format!("http://svc.test:{port}"))]));

    let request = connect_request(&format!("svc.test:{port}"), Some(&basic(&token(&lease))));
    let (mut stream, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "200", "{head}");
    stream.write_all(b"plain http").await.unwrap();
    let mut echoed = [0u8; 10];
    stream.read_exact(&mut echoed).await.unwrap();
    assert_eq!(&echoed, b"plain http");

    // Another port of the same host is still not named.
    let other = connect_request("svc.test:1", Some(&basic(&token(&lease))));
    let (_, head) = send(&proxy, &other).await;
    assert_eq!(status(&head), "403", "{head}");
    assert_eq!(blocked.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn unlisted_origin_403_and_recorded() {
    let (proxy, blocked) = start(resolver(&[("other.test", &["93.184.216.34"])])).await;
    let lease = proxy.lease("c1", rules(vec![public("https://api.test")]));

    let request = connect_request("other.test:443", Some(&basic(&token(&lease))));
    let (_, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "403", "{head}");
    assert_eq!(
        *blocked.lock().unwrap(),
        [("c1".to_string(), "https://other.test".to_string())]
    );
}

#[tokio::test]
async fn private_address_refused_for_public_rule() {
    let (proxy, blocked) = start(resolver(&[("api.test", &["10.0.0.5"])])).await;
    let lease = proxy.lease("c1", rules(vec![public("https://api.test")]));

    let request = connect_request("api.test:443", Some(&basic(&token(&lease))));
    let (_, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "403", "{head}");
    // The user can't fix this by allowing the host, so it isn't listed.
    assert!(blocked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn mixed_dns_answers_refused() {
    let (proxy, _) = start(resolver(&[("api.test", &["93.184.216.34", "127.0.0.1"])])).await;
    let lease = proxy.lease("c1", rules(vec![public("https://api.test")]));

    let request = connect_request("api.test:443", Some(&basic(&token(&lease))));
    let (_, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "403", "{head}");
}

#[tokio::test]
async fn allow_takes_effect_on_next_connect() {
    let port = echo_server().await;
    let (proxy, blocked) = start(resolver(&[])).await;
    let allowed: Arc<Mutex<Vec<EndpointRule>>> = Arc::default();
    let current = allowed.clone();
    let lease = proxy.lease("c1", Arc::new(move || current.lock().unwrap().clone()));
    let request = connect_request(&format!("127.0.0.1:{port}"), Some(&basic(&token(&lease))));

    let (_, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "403", "{head}");
    assert_eq!(blocked.lock().unwrap().len(), 1);

    allowed
        .lock()
        .unwrap()
        .push(local(&format!("https://127.0.0.1:{port}")));
    let (_, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "200", "{head}");
}

#[tokio::test]
async fn an_install_lease_refuses_without_reporting_the_host() {
    let (proxy, blocked) = start(resolver(&[])).await;
    let request =
        |lease: &ProxyLease| connect_request("unlisted.test:443", Some(&basic(&token(lease))));
    let install = proxy.install_lease("c1", rules(Vec::new()));
    let (_, head) = send(&proxy, &request(&install)).await;
    assert_eq!(status(&head), "403", "{head}");
    assert!(blocked.lock().unwrap().is_empty());
    // A server's lease still reports it, which is what lets the person allow it.
    let server = proxy.lease("c1", rules(Vec::new()));
    let (_, head) = send(&proxy, &request(&server)).await;
    assert_eq!(status(&head), "403", "{head}");
    assert_eq!(blocked.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn dropped_lease_token_stops_working() {
    let port = echo_server().await;
    let (proxy, _) = start(resolver(&[])).await;
    let lease = proxy.lease(
        "c1",
        rules(vec![local(&format!("https://127.0.0.1:{port}"))]),
    );
    let request = connect_request(&format!("127.0.0.1:{port}"), Some(&basic(&token(&lease))));

    let (_, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "200", "{head}");

    drop(lease);
    let (_, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "407", "{head}");
}

#[tokio::test]
async fn tunnels_are_limited_per_lease() {
    let port = echo_server().await;
    let (proxy, _) = start(resolver(&[])).await;
    let lease = proxy.lease(
        "c1",
        rules(vec![local(&format!("https://127.0.0.1:{port}"))]),
    );
    let other = proxy.lease(
        "c2",
        rules(vec![local(&format!("https://127.0.0.1:{port}"))]),
    );
    let request = connect_request(&format!("127.0.0.1:{port}"), Some(&basic(&token(&lease))));

    let mut open = Vec::new();
    for _ in 0..MAX_TUNNELS_PER_LEASE {
        let (stream, head) = send(&proxy, &request).await;
        assert_eq!(status(&head), "200", "{head}");
        open.push(stream);
    }
    let (_, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "429", "{head}");

    // Another child's tunnels are counted apart.
    let theirs = connect_request(&format!("127.0.0.1:{port}"), Some(&basic(&token(&other))));
    let (_, head) = send(&proxy, &theirs).await;
    assert_eq!(status(&head), "200", "{head}");

    // Closing one frees a place, once the proxy sees it closed: that takes
    // as long as the machine is busy, so ask until it does.
    open.pop();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let (_, head) = send(&proxy, &request).await;
        if status(&head) == "200" {
            break;
        }
        assert_eq!(status(&head), "429", "{head}");
        assert!(
            tokio::time::Instant::now() < deadline,
            "a closed tunnel was never noticed"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn idle_tunnel_is_closed() {
    let port = echo_server().await;
    let (proxy, _) = start_idle(resolver(&[]), Duration::from_millis(200)).await;
    let lease = proxy.lease(
        "c1",
        rules(vec![local(&format!("https://127.0.0.1:{port}"))]),
    );
    let request = connect_request(&format!("127.0.0.1:{port}"), Some(&basic(&token(&lease))));

    let (mut stream, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "200", "{head}");
    let mut buf = [0u8; 1];
    let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf))
        .await
        .expect("the idle tunnel stays open");
    assert!(matches!(read, Ok(0) | Err(_)));
}

/// Whether the other end of `stream` closes, which a read answers with
/// nothing or an error.
async fn closes(stream: &mut TcpStream) -> bool {
    let mut buf = [0u8; 1];
    matches!(
        tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf)).await,
        Ok(Ok(0) | Err(_))
    )
}

#[tokio::test]
async fn dropping_lease_closes_open_tunnels() {
    let port = echo_server().await;
    let (proxy, _) = start(resolver(&[])).await;
    let lease = proxy.lease(
        "c1",
        rules(vec![local(&format!("https://127.0.0.1:{port}"))]),
    );
    let request = connect_request(&format!("127.0.0.1:{port}"), Some(&basic(&token(&lease))));
    let (mut stream, head) = send(&proxy, &request).await;
    assert_eq!(status(&head), "200", "{head}");
    stream.write_all(b"up").await.unwrap();
    let mut echoed = [0u8; 2];
    stream.read_exact(&mut echoed).await.unwrap();

    drop(lease);
    assert!(closes(&mut stream).await, "the tunnel outlived its lease");
}

#[tokio::test]
async fn removing_allowed_host_closes_its_tunnel() {
    let (kept, removed) = (echo_server().await, echo_server().await);
    let (proxy, _) = start(resolver(&[])).await;
    let allowed: Arc<Mutex<Vec<EndpointRule>>> = Arc::new(Mutex::new(vec![
        local(&format!("https://127.0.0.1:{kept}")),
        local(&format!("https://127.0.0.1:{removed}")),
    ]));
    let current = allowed.clone();
    let lease = proxy.lease("c1", Arc::new(move || current.lock().unwrap().clone()));
    let auth = basic(&token(&lease));
    let (mut keeps, head) = send(
        &proxy,
        &connect_request(&format!("127.0.0.1:{kept}"), Some(&auth)),
    )
    .await;
    assert_eq!(status(&head), "200", "{head}");
    let (mut goes, head) = send(
        &proxy,
        &connect_request(&format!("127.0.0.1:{removed}"), Some(&auth)),
    )
    .await;
    assert_eq!(status(&head), "200", "{head}");

    allowed.lock().unwrap().pop();
    // Another connector's change touches nothing here.
    proxy.rules_changed("c2");
    keeps.write_all(b"still").await.unwrap();
    let mut echoed = [0u8; 5];
    keeps.read_exact(&mut echoed).await.unwrap();
    goes.write_all(b"still").await.unwrap();
    goes.read_exact(&mut echoed).await.unwrap();

    proxy.rules_changed("c1");
    assert!(closes(&mut goes).await, "the tunnel outlived its rule");
    keeps.write_all(b"still").await.unwrap();
    keeps.read_exact(&mut echoed).await.unwrap();
    assert_eq!(&echoed, b"still");
}

/// An HTTP server that answers every request with `answer` and keeps the
/// request heads it saw. Returns its port.
async fn http_server(answer: &'static str) -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let heads = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let heads = heads.clone();
            tokio::spawn(async move {
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    let mut byte = [0u8; 1];
                    if stream.read(&mut byte).await.unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                heads.lock().unwrap().push(String::from_utf8(head).unwrap());
                let _ = stream.write_all(answer.as_bytes()).await;
            });
        }
    });
    (port, seen)
}

fn get_request(url: &str, auth: &str) -> String {
    format!("GET {url} HTTP/1.1\r\nHost: ignored\r\nProxy-Authorization: {auth}\r\nConnection: close\r\n\r\n")
}

/// Everything the proxy sends back until it closes the connection.
async fn exchange(proxy: &EgressProxy, request: &str) -> String {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, proxy.port()))
        .await
        .unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).await.unwrap();
    String::from_utf8(response).unwrap()
}

#[tokio::test]
async fn plain_http_only_for_local_rules() {
    let (port, seen) = http_server(
        "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/elsewhere\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
    )
    .await;
    let (proxy, blocked) = start(resolver(&[("api.test", &["93.184.216.34"])])).await;
    let lease = proxy.lease(
        "c1",
        rules(vec![
            local(&format!("http://127.0.0.1:{port}")),
            public("https://api.test"),
        ]),
    );
    let auth = basic(&token(&lease));

    // A local origin is forwarded once, and its redirect is passed back.
    let response = exchange(
        &proxy,
        &get_request(&format!("http://127.0.0.1:{port}/path?q=1"), &auth),
    )
    .await;
    assert!(response.starts_with("HTTP/1.1 302"), "{response}");
    assert!(
        response.contains("elsewhere") && response.ends_with("ok"),
        "{response}"
    );
    let heads = seen.lock().unwrap().clone();
    assert_eq!(heads.len(), 1);
    assert!(
        heads[0].starts_with("GET /path?q=1 HTTP/1.1"),
        "{}",
        heads[0]
    );
    assert!(
        !heads[0].to_lowercase().contains("proxy-authorization"),
        "{}",
        heads[0]
    );
    assert!(blocked.lock().unwrap().is_empty());

    // A public origin has no plain-HTTP form.
    let response = exchange(&proxy, &get_request("http://api.test/", &auth)).await;
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    // Nor does https in absolute form.
    let response = exchange(&proxy, &get_request("https://api.test/", &auth)).await;
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    // An origin no rule names is refused and recorded.
    let response = exchange(&proxy, &get_request("http://127.0.0.1:1/", &auth)).await;
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    assert!(blocked
        .lock()
        .unwrap()
        .iter()
        .any(|(_, origin)| origin == "http://127.0.0.1:1"));
    assert_eq!(seen.lock().unwrap().len(), 1);
}

/// An MCP App's webview can't send a proxy password, so its own port is its
/// lease.
#[tokio::test]
async fn an_app_port_needs_no_password_and_keeps_to_its_rules() {
    let port = echo_server().await;
    let (proxy, blocked) = start(resolver(&[("svc.test", &["127.0.0.1"])])).await;
    let origin = format!("https://svc.test:{port}");
    let app = proxy
        .open_port("c1", rules(vec![local(&origin)]))
        .await
        .unwrap();

    let target = format!("svc.test:{port}");
    let (mut stream, head) = send_to(app.port(), &connect_request(&target, None)).await;
    assert_eq!(status(&head), "200", "{head}");
    stream.write_all(b"app").await.unwrap();
    let mut echoed = [0u8; 3];
    stream.read_exact(&mut echoed).await.unwrap();
    assert_eq!(&echoed, b"app");

    let (_, head) = send_to(app.port(), &connect_request("svc.test:1", None)).await;
    assert_eq!(status(&head), "403", "{head}");
    assert_eq!(
        *blocked.lock().unwrap(),
        [("c1".to_string(), "https://svc.test:1".to_string())]
    );
    // The shared port still wants a password.
    let (_, head) = send(&proxy, &connect_request(&target, None)).await;
    assert_eq!(status(&head), "407", "{head}");
}

#[tokio::test]
async fn closing_an_app_port_ends_it_and_its_tunnels() {
    let port = echo_server().await;
    let (proxy, _) = start(resolver(&[])).await;
    let app = proxy
        .open_port(
            "c1",
            rules(vec![local(&format!("https://127.0.0.1:{port}"))]),
        )
        .await
        .unwrap();
    let app_port = app.port();
    let request = connect_request(&format!("127.0.0.1:{port}"), None);
    let (mut stream, head) = send_to(app_port, &request).await;
    assert_eq!(status(&head), "200", "{head}");

    drop(app);
    assert!(closes(&mut stream).await, "the tunnel outlived its app");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        TcpStream::connect((Ipv4Addr::LOCALHOST, app_port))
            .await
            .is_err(),
        "the port outlived its app"
    );
}

#[tokio::test]
async fn an_app_port_follows_its_connectors_rules() {
    let port = echo_server().await;
    let (proxy, _) = start(resolver(&[])).await;
    let allowed: Arc<Mutex<Vec<EndpointRule>>> = Arc::new(Mutex::new(vec![local(&format!(
        "https://127.0.0.1:{port}"
    ))]));
    let current = allowed.clone();
    let app = proxy
        .open_port("c1", Arc::new(move || current.lock().unwrap().clone()))
        .await
        .unwrap();
    let request = connect_request(&format!("127.0.0.1:{port}"), None);
    let (mut stream, head) = send_to(app.port(), &request).await;
    assert_eq!(status(&head), "200", "{head}");

    allowed.lock().unwrap().clear();
    proxy.rules_changed("c1");
    assert!(closes(&mut stream).await, "the tunnel outlived its rule");
}
