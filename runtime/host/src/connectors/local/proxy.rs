//! The egress proxy sandboxed children reach the network through (design
//! r3 §5.3 "Children can't bypass it", stdio design §6.4). It listens on
//! loopback; each child holds a lease whose token it presents as the proxy
//! password. Every request is checked against that connector's endpoint rules
//! by [`EgressGuard`], with names resolved here, so the child needs no DNS.
//!
//! `CONNECT host:port` becomes a byte tunnel once the address passed the
//! guard. It matches an `https` rule, or for a `local` rule an `http` one too:
//! Node sends even plain `http://` fetches through `CONNECT`. Plain `http://`
//! requests are forwarded only to origins of a `local` rule, once, without
//! following redirects. Anything else is refused.
//!
//! A tunnel ends with its lease, and when the connector's rules change and no
//! longer name its origin ([`EgressProxy::rules_changed`]).

use std::collections::HashMap;
use std::convert::Infallible;
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::body::Body;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use http::header::{self, HeaderMap, HeaderValue};
use http::{Method, Request, Response, StatusCode};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use rand::RngCore;
use subtle::ConstantTimeEq;
use tokio::io::{copy_bidirectional, AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use url::{Host, Url};

use crate::connectors::egress::{EgressError, EgressGuard, EndpointRule, NetworkClass, Resolver};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Open `CONNECT` tunnels one lease may hold.
const MAX_TUNNELS_PER_LEASE: usize = 64;
/// A tunnel that carries nothing for this long is closed.
const IDLE_TUNNEL: Duration = Duration::from_secs(10 * 60);

/// Called with the connector id and the origin a request to was refused
/// because no endpoint rule names it.
pub type OnBlocked = Arc<dyn Fn(&str, &str) + Send + Sync>;
/// The connector's endpoint rules as they are now.
pub type RulesFn = Arc<dyn Fn() -> Vec<EndpointRule> + Send + Sync>;

pub struct EgressProxy {
    shared: Arc<Shared>,
    port: u16,
    accept: JoinHandle<()>,
}

struct Shared {
    resolver: Arc<dyn Resolver>,
    on_blocked: OnBlocked,
    idle: Duration,
    /// Token to the child it was issued to.
    leases: Mutex<HashMap<String, Arc<Lease>>>,
}

struct Lease {
    connector_id: String,
    rules: RulesFn,
    /// Whether a refused host is reported to the connector's list.
    report_blocked: bool,
    tunnels: Arc<Semaphore>,
    /// Cancelled when the lease is dropped; every tunnel's token is a child.
    revoked: CancellationToken,
    /// The tunnels that are open now, by number.
    open: Mutex<HashMap<u64, OpenTunnel>>,
    next_tunnel: AtomicU64,
}

/// Where an open tunnel goes, and how to end it.
struct OpenTunnel {
    url: Url,
    cancel: CancellationToken,
}

impl Lease {
    fn open(&self) -> std::sync::MutexGuard<'_, HashMap<u64, OpenTunnel>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Takes a tunnel off its lease's list when the tunnel ends any way.
struct Registered {
    lease: Arc<Lease>,
    number: u64,
}

impl Drop for Registered {
    fn drop(&mut self) {
        self.lease.open().remove(&self.number);
    }
}

impl EgressProxy {
    /// Starts listening on `127.0.0.1` at a port the system picks.
    pub async fn start(
        resolver: Arc<dyn Resolver>,
        on_blocked: OnBlocked,
    ) -> io::Result<Arc<Self>> {
        Self::start_with(resolver, on_blocked, IDLE_TUNNEL).await
    }

    async fn start_with(
        resolver: Arc<dyn Resolver>,
        on_blocked: OnBlocked,
        idle: Duration,
    ) -> io::Result<Arc<Self>> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        let shared = Arc::new(Shared {
            resolver,
            on_blocked,
            idle,
            leases: Mutex::new(HashMap::new()),
        });
        let accept = tokio::spawn(accept_loop(listener, shared.clone(), None));
        Ok(Arc::new(Self {
            shared,
            port,
            accept,
        }))
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Registers a child. `rules` is read for every request, so an endpoint
    /// the user allows works from the child's next connection on. The token
    /// stops working when the returned lease is dropped. A host it is refused
    /// is reported to `on_blocked`, for the person to allow.
    pub fn lease(&self, connector_id: &str, rules: RulesFn) -> ProxyLease {
        self.lease_with(connector_id, rules, true)
    }

    /// A loopback port of its own for one MCP App's webview, which can't send
    /// a proxy password (WebKit and WebView2 take only a proxy's host and
    /// port). Every request on it runs under `rules` for connector
    /// `connector_id`, as a lease's would; a host it is refused is reported.
    /// The port and its tunnels close when the returned [`AppPort`] is
    /// dropped. A local process that finds the port reaches only what the
    /// connector may, which it could reach directly anyway.
    pub async fn open_port(&self, connector_id: &str, rules: RulesFn) -> io::Result<AppPort> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        // Leased like a child, so rule changes reach it; its token is never
        // given out.
        let lease = self.lease_with(connector_id, rules, true);
        let held = self.shared.leases().get(&lease.token).cloned();
        let accept = tokio::spawn(accept_loop(listener, self.shared.clone(), held));
        Ok(AppPort {
            port,
            accept,
            _lease: lease,
        })
    }

    /// A lease for an install. A host it is refused is logged, not reported:
    /// allowing it later can't help an install, whose hosts are the
    /// registries' alone.
    pub fn install_lease(&self, connector_id: &str, rules: RulesFn) -> ProxyLease {
        self.lease_with(connector_id, rules, false)
    }

    fn lease_with(&self, connector_id: &str, rules: RulesFn, report_blocked: bool) -> ProxyLease {
        let mut bytes = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        let token = URL_SAFE_NO_PAD.encode(bytes);
        let lease = Arc::new(Lease {
            connector_id: connector_id.to_string(),
            rules,
            report_blocked,
            tunnels: Arc::new(Semaphore::new(MAX_TUNNELS_PER_LEASE)),
            revoked: CancellationToken::new(),
            open: Mutex::default(),
            next_tunnel: AtomicU64::new(0),
        });
        self.shared.leases().insert(token.clone(), lease);
        ProxyLease {
            shared: self.shared.clone(),
            port: self.port,
            token,
        }
    }
}

impl EgressProxy {
    /// Connector `id`'s rules changed: closes the open tunnels of its leases
    /// whose origin the rules no longer allow. The others go on.
    pub fn rules_changed(&self, connector_id: &str) {
        let leases: Vec<Arc<Lease>> = self
            .shared
            .leases()
            .values()
            .filter(|lease| lease.connector_id == connector_id)
            .cloned()
            .collect();
        for lease in leases {
            self.shared.close_disallowed(&lease);
        }
    }
}

impl Drop for EgressProxy {
    fn drop(&mut self) {
        self.accept.abort();
    }
}

/// One MCP App's own proxy port; closed when dropped.
pub struct AppPort {
    port: u16,
    accept: JoinHandle<()>,
    _lease: ProxyLease,
}

impl AppPort {
    pub fn port(&self) -> u16 {
        self.port
    }

    /// What the app's webview is given as its proxy.
    pub fn proxy_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

impl Drop for AppPort {
    fn drop(&mut self) {
        // Stops accepting; the lease, dropped next, ends its tunnels.
        self.accept.abort();
    }
}

pub struct ProxyLease {
    shared: Arc<Shared>,
    port: u16,
    token: String,
}

impl ProxyLease {
    /// What the child's `HTTPS_PROXY` and friends are set to.
    pub fn proxy_url(&self) -> String {
        format!("http://zwiim:{}@127.0.0.1:{}", self.token, self.port)
    }
}

impl Drop for ProxyLease {
    fn drop(&mut self) {
        let lease = self.shared.leases().remove(&self.token);
        if let Some(lease) = lease {
            lease.revoked.cancel();
        }
    }
}

impl Shared {
    fn leases(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Lease>>> {
        self.leases.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The lease whose token the request presents as its proxy password.
    /// Every token is compared, in constant time, so timing doesn't say how
    /// much of a guess matched.
    fn authenticate(&self, headers: &HeaderMap) -> Option<Arc<Lease>> {
        let presented = proxy_password(headers)?;
        let leases = self.leases();
        let mut found = None;
        for (token, lease) in leases.iter() {
            if bool::from(token.as_bytes().ct_eq(&presented)) {
                found = Some(lease.clone());
            }
        }
        found
    }

    /// Cancels `lease`'s open tunnels whose origin its rules don't name now.
    fn close_disallowed(&self, lease: &Lease) {
        let guard = EgressGuard::new((lease.rules)(), self.resolver.clone());
        for tunnel in lease.open().values() {
            let allowed =
                guard.check_url(&tunnel.url).is_ok() || plain_local(&guard, &tunnel.url).is_some();
            if !allowed {
                tunnel.cancel.cancel();
            }
        }
    }

    /// A request on the shared port, which names its lease by its password,
    /// or on an app's own port, which is `held`'s.
    async fn handle(&self, req: Request<Incoming>, held: Option<Arc<Lease>>) -> Response<Body> {
        let lease = match held {
            // A connection that outlived its app's port serves nothing more.
            Some(lease) if lease.revoked.is_cancelled() => {
                return reply(StatusCode::FORBIDDEN, "the app is closed")
            }
            Some(lease) => lease,
            None => match self.authenticate(req.headers()) {
                Some(lease) => lease,
                None => return proxy_auth_required(),
            },
        };
        if req.method() == Method::CONNECT {
            self.connect(lease, req).await
        } else {
            self.forward(&lease, req).await
        }
    }

    async fn connect(&self, lease: Arc<Lease>, mut req: Request<Incoming>) -> Response<Body> {
        let Some(url) = req.uri().authority().and_then(connect_url) else {
            return reply(StatusCode::BAD_REQUEST, "CONNECT needs host:port");
        };
        let guard = EgressGuard::new((lease.rules)(), self.resolver.clone());
        let url = match guard.check_url(&url) {
            Ok(_) => url,
            Err(refusal) => match plain_local(&guard, &url) {
                Some(plain) => plain,
                None => return self.refuse(&lease, &url, refusal),
            },
        };
        let Ok(permit) = lease.tunnels.clone().try_acquire_owned() else {
            return reply(StatusCode::TOO_MANY_REQUESTS, "too many open tunnels");
        };
        let upstream = match connect_checked(&guard, &url).await {
            Ok(stream) => stream,
            Err(failure) => return self.refuse(&lease, &url, failure),
        };
        let upgraded = hyper::upgrade::on(&mut req);
        let idle = self.idle;
        let cancel = lease.revoked.child_token();
        let number = lease.next_tunnel.fetch_add(1, Ordering::Relaxed);
        lease.open().insert(
            number,
            OpenTunnel {
                url,
                cancel: cancel.clone(),
            },
        );
        // The rules may have changed while the connection was made.
        self.close_disallowed(&lease);
        let registered = Registered { lease, number };
        tokio::spawn(async move {
            let _permit: OwnedSemaphorePermit = permit;
            let _registered = registered;
            let carry = async {
                if let Ok(client) = upgraded.await {
                    tunnel(TokioIo::new(client), upstream, idle).await;
                }
            };
            tokio::select! {
                _ = carry => {}
                _ = cancel.cancelled() => {}
            }
        });
        Response::new(Body::empty())
    }

    /// An absolute-form `http://` request, sent once to an origin of a
    /// `local` rule. Its answer goes back as it is, redirects included.
    async fn forward(&self, lease: &Lease, req: Request<Incoming>) -> Response<Body> {
        let uri = req.uri().clone();
        if uri.scheme_str() != Some("http") {
            return match uri.scheme() {
                Some(_) => reply(StatusCode::FORBIDDEN, "only http is forwarded"),
                None => reply(StatusCode::BAD_REQUEST, "send an absolute URL or CONNECT"),
            };
        }
        let Ok(url) = Url::parse(&uri.to_string()) else {
            return reply(StatusCode::BAD_REQUEST, "not a URL");
        };
        let guard = EgressGuard::new((lease.rules)(), self.resolver.clone());
        match guard.check_url(&url) {
            Ok(rule) if rule.network_class() == NetworkClass::Local => {}
            Ok(_) => return reply(StatusCode::FORBIDDEN, "plain http is for local endpoints"),
            Err(refusal) => return self.refuse(lease, &url, refusal),
        }
        let upstream = match connect_checked(&guard, &url).await {
            Ok(stream) => stream,
            Err(failure) => return self.refuse(lease, &url, failure),
        };
        match send_once(upstream, &url, req).await {
            Ok(response) => response.map(Body::new),
            Err(e) => {
                tracing::debug!("[connectors] proxy request failed: {e}");
                reply(StatusCode::BAD_GATEWAY, "the request failed")
            }
        }
    }

    /// The answer to a request the guard turned down. Only an origin no rule
    /// names is recorded as blocked: that is the one the user can allow.
    fn refuse(&self, lease: &Lease, url: &Url, error: EgressError) -> Response<Body> {
        match error {
            EgressError::NotAllowed { origin } if !lease.report_blocked => {
                tracing::info!(
                    "[connectors] an install of {} was refused {origin}",
                    lease.connector_id
                );
                reply(StatusCode::FORBIDDEN, "not an endpoint of this install")
            }
            EgressError::NotAllowed { origin } => {
                (self.on_blocked)(&lease.connector_id, &origin);
                reply(StatusCode::FORBIDDEN, "not an endpoint of this connector")
            }
            EgressError::RefusedAddress { .. } | EgressError::InvalidRule { .. } => {
                reply(StatusCode::FORBIDDEN, "the address is refused")
            }
            other => {
                tracing::debug!(
                    "[connectors] proxy couldn't reach {}: {other}",
                    url.origin().ascii_serialization()
                );
                reply(StatusCode::BAD_GATEWAY, "couldn't connect")
            }
        }
    }
}

async fn accept_loop(listener: TcpListener, shared: Arc<Shared>, held: Option<Arc<Lease>>) {
    loop {
        let stream = match listener.accept().await {
            Ok((stream, _)) => stream,
            Err(e) => {
                tracing::warn!("[connectors] egress proxy couldn't accept: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let (shared, held) = (shared.clone(), held.clone());
        tokio::spawn(async move {
            let service = service_fn(|req| {
                let (shared, held) = (shared.clone(), held.clone());
                async move { Ok::<_, Infallible>(shared.handle(req, held).await) }
            });
            let served = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
            if let Err(e) = served {
                tracing::debug!("[connectors] egress proxy connection ended: {e}");
            }
        });
    }
}

/// The password of the request's `Proxy-Authorization: Basic` credential.
fn proxy_password(headers: &HeaderMap) -> Option<Vec<u8>> {
    let value = headers.get(header::PROXY_AUTHORIZATION)?.to_str().ok()?;
    let (scheme, encoded) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let decoded = STANDARD.decode(encoded.trim()).ok()?;
    let colon = decoded.iter().position(|&b| b == b':')?;
    Some(decoded[colon + 1..].to_vec())
}

/// `https://host:port/` for a `CONNECT` target, which must name a port.
fn connect_url(authority: &http::uri::Authority) -> Option<Url> {
    authority.port_u16()?;
    let url = Url::parse(&format!("https://{authority}/")).ok()?;
    (url.username().is_empty() && url.password().is_none()).then_some(url)
}

/// `url` as an `http` origin, when a `local` rule names that exact host and
/// port. A public rule is `https` only.
fn plain_local(guard: &EgressGuard, url: &Url) -> Option<Url> {
    let mut plain = url.clone();
    plain.set_scheme("http").ok()?;
    match guard.check_url(&plain) {
        Ok(rule) if rule.network_class() == NetworkClass::Local => Some(plain),
        _ => None,
    }
}

/// Opens a connection to `url`'s host, only to addresses the guard checked.
async fn connect_checked(guard: &EgressGuard, url: &Url) -> Result<TcpStream, EgressError> {
    let port = url
        .port_or_known_default()
        .ok_or_else(|| EgressError::Connect("no port".into()))?;
    let attempt = async {
        let ips = match url.host() {
            // `check_url` has already checked an IP literal.
            Some(Host::Ipv4(ip)) => vec![ip.into()],
            Some(Host::Ipv6(ip)) => vec![ip.into()],
            Some(Host::Domain(name)) => guard.resolve(name).await?,
            None => return Err(EgressError::Connect("no host".into())),
        };
        let mut last = EgressError::Connect("no addresses".into());
        for ip in ips {
            match TcpStream::connect(SocketAddr::new(ip, port)).await {
                Ok(stream) => return Ok(stream),
                Err(e) => last = EgressError::Connect(e.to_string()),
            }
        }
        Err(last)
    };
    tokio::time::timeout(CONNECT_TIMEOUT, attempt)
        .await
        .unwrap_or_else(|_| Err(EgressError::Connect("timed out".into())))
}

/// Sends `req` over `upstream` as an origin-form request and returns the
/// answer. The connection is used for this request only.
async fn send_once(
    upstream: TcpStream,
    url: &Url,
    req: Request<Incoming>,
) -> Result<Response<Incoming>, hyper::Error> {
    let (mut parts, body) = req.into_parts();
    parts.uri = http::Uri::try_from(&url[url::Position::BeforePath..url::Position::AfterQuery])
        .expect("a parsed URL's path and query make a URI");
    for name in [
        header::PROXY_AUTHORIZATION,
        header::CONNECTION,
        header::UPGRADE,
        header::HeaderName::from_static("proxy-connection"),
        header::HeaderName::from_static("keep-alive"),
    ] {
        parts.headers.remove(name);
    }
    let authority = &url[url::Position::BeforeHost..url::Position::AfterPort];
    parts.headers.insert(
        header::HOST,
        HeaderValue::from_str(authority).expect("a parsed URL's host is a header value"),
    );
    parts
        .headers
        .insert(header::CONNECTION, HeaderValue::from_static("close"));
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(upstream)).await?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    sender.send_request(Request::from_parts(parts, body)).await
}

/// Copies both ways until either side closes or nothing moves for `idle`.
async fn tunnel(client: TokioIo<hyper::upgrade::Upgraded>, upstream: TcpStream, idle: Duration) {
    let activity = Arc::new(Activity::new());
    let mut client = Watched::new(client, activity.clone());
    let mut upstream = Watched::new(upstream, activity.clone());
    tokio::select! {
        _ = copy_bidirectional(&mut client, &mut upstream) => {}
        _ = activity.idle_for(idle) => {}
    }
}

/// When a tunnel last moved a byte.
struct Activity {
    start: Instant,
    last_ms: AtomicU64,
}

impl Activity {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            last_ms: AtomicU64::new(0),
        }
    }

    fn touch(&self) {
        let now = self.start.elapsed().as_millis() as u64;
        self.last_ms.store(now, Ordering::Relaxed);
    }

    /// Returns once `idle` has passed with no [`Self::touch`].
    async fn idle_for(&self, idle: Duration) {
        loop {
            let since_last = self
                .start
                .elapsed()
                .saturating_sub(Duration::from_millis(self.last_ms.load(Ordering::Relaxed)));
            match idle.checked_sub(since_last) {
                Some(left) if !left.is_zero() => tokio::time::sleep(left).await,
                _ => return,
            }
        }
    }
}

/// A stream that reports its reads and writes to an [`Activity`].
struct Watched<S> {
    inner: S,
    activity: Arc<Activity>,
}

impl<S> Watched<S> {
    fn new(inner: S, activity: Arc<Activity>) -> Self {
        Self { inner, activity }
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for Watched<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let poll = Pin::new(&mut self.inner).poll_read(cx, buf);
        if matches!(poll, Poll::Ready(Ok(()))) {
            self.activity.touch();
        }
        poll
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Watched<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<io::Result<usize>> {
        let poll = Pin::new(&mut self.inner).poll_write(cx, data);
        if matches!(poll, Poll::Ready(Ok(_))) {
            self.activity.touch();
        }
        poll
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

fn proxy_auth_required() -> Response<Body> {
    let mut response = reply(
        StatusCode::PROXY_AUTHENTICATION_REQUIRED,
        "proxy sign-in needed",
    );
    response.headers_mut().insert(
        header::PROXY_AUTHENTICATE,
        HeaderValue::from_static(r#"Basic realm="zwiim""#),
    );
    response
}

fn reply(status: StatusCode, text: &'static str) -> Response<Body> {
    let mut response = Response::new(Body::from(text));
    *response.status_mut() = status;
    response
}

#[cfg(test)]
mod tests;
