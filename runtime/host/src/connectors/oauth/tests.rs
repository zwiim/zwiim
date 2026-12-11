//! PKCE, metadata checks and the callback listener, without any network
//! beyond loopback.

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use url::Url;

use super::*;

const ISSUER: &str = "https://auth.example.com";

fn metadata(issuer: &str, methods: &[&str]) -> ServerMetadata {
    serde_json::from_value(serde_json::json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/authorize"),
        "token_endpoint": format!("{issuer}/token"),
        "code_challenge_methods_supported": methods,
    }))
    .unwrap()
}

#[test]
fn a_server_without_s256_is_refused() {
    let none = metadata(ISSUER, &[]);
    assert_eq!(none.check(ISSUER), Err(OauthError::NoS256));
    assert_eq!(OauthError::NoS256.code(), "oauth_no_s256");
    assert!(metadata(ISSUER, &["S256"]).check(ISSUER).is_ok());
}

#[test]
fn plain_only_is_refused() {
    let plain = metadata(ISSUER, &["plain"]);
    assert_eq!(plain.check(ISSUER), Err(OauthError::NoS256));
}

#[test]
fn metadata_for_another_issuer_is_refused() {
    // The server named in the service's metadata answers, after a redirect,
    // with metadata that says it is someone else.
    let other = metadata("https://elsewhere.example.com", &["S256"]);
    let error = other.check(ISSUER).unwrap_err();
    assert_eq!(error.code(), "oauth_issuer");
}

#[test]
fn an_issuer_is_the_same_spelled_with_a_trailing_slash() {
    // As the MCP SDK's `issuersMatch`: parsed, one trailing `/` either way.
    for (a, b) in [
        ("https://auth.example.com", "https://auth.example.com/"),
        (
            "https://auth.example.com/tenant/",
            "https://auth.example.com/tenant",
        ),
        ("https://Auth.Example.com:443", "https://auth.example.com"),
    ] {
        assert!(issuers_match(a, b), "{a} {b}");
        assert!(issuers_match(b, a), "{b} {a}");
    }
    for (a, b) in [
        (
            "https://auth.example.com",
            "https://auth.example.com.evil.com",
        ),
        (
            "https://auth.example.com/tenant",
            "https://auth.example.com/other",
        ),
        ("https://auth.example.com/a", "https://auth.example.com/a//"),
        ("http://auth.example.com", "https://auth.example.com"),
    ] {
        assert!(!issuers_match(a, b), "{a} {b}");
    }
    assert!(metadata("https://auth.example.com/", &["S256"])
        .check(ISSUER)
        .is_ok());
}

#[test]
fn endpoints_must_be_https_except_on_loopback() {
    let mut plain_http = metadata(ISSUER, &["S256"]);
    plain_http.token_endpoint = "http://auth.example.com/token".into();
    assert_eq!(
        plain_http.check(ISSUER).unwrap_err().code(),
        "oauth_discovery"
    );

    let local = metadata("http://127.0.0.1:9000", &["S256"]);
    assert!(local.check("http://127.0.0.1:9000").is_ok());
    // A name that merely sounds local is not.
    let named = metadata("http://localhost:9000", &["S256"]);
    assert!(named.check("http://localhost:9000").is_err());
}

#[test]
fn the_challenge_is_the_sha256_of_the_verifier() {
    // RFC 7636 appendix B.
    let pkce = Pkce::from_verifier("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".into());
    assert_eq!(
        pkce.challenge,
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
}

#[test]
fn a_new_verifier_is_long_enough_and_never_repeats() {
    let (a, b) = (Pkce::new(), Pkce::new());
    assert!((43..=128).contains(&a.verifier.len()));
    assert_ne!(a.verifier, b.verifier);
    assert!(!format!("{a:?}").contains(&a.verifier));
    // 128 bits, base64url.
    assert_eq!(new_state().len(), 22);
    assert_ne!(new_state(), new_state());
}

#[test]
fn resource_metadata_is_read_from_the_challenge() {
    let challenge = r#"Bearer realm="mcp", error="invalid_token", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp", scope="read write""#;
    assert_eq!(
        resource_metadata_url(challenge).unwrap().as_str(),
        "https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
    );
    assert_eq!(
        challenge_param(challenge, "scope").as_deref(),
        Some("read write")
    );
    // Unquoted, in another case, and absent.
    assert!(resource_metadata_url("Bearer Resource_Metadata=https://a.example/x").is_some());
    assert!(resource_metadata_url("Bearer realm=\"mcp\"").is_none());
    assert!(resource_metadata_url("Bearer resource_metadata=\"file:///etc/passwd\"").is_none());
    // The name isn't found inside another parameter's value.
    assert!(
        resource_metadata_url(r#"Bearer realm="resource_metadata=https://a.example/x""#).is_none()
    );
}

#[test]
fn well_known_addresses_follow_the_order_clients_try() {
    let resource = Url::parse("https://mcp.example.com/v1/mcp").unwrap();
    let candidates: Vec<_> = resource_metadata_candidates(&resource)
        .iter()
        .map(Url::to_string)
        .collect();
    assert_eq!(
        candidates,
        [
            "https://mcp.example.com/.well-known/oauth-protected-resource/v1/mcp",
            "https://mcp.example.com/.well-known/oauth-protected-resource",
        ]
    );
    let issuer = Url::parse("https://auth.example.com/tenant").unwrap();
    let candidates: Vec<_> = server_metadata_candidates(&issuer)
        .iter()
        .map(Url::to_string)
        .collect();
    assert_eq!(
        candidates,
        [
            "https://auth.example.com/.well-known/oauth-authorization-server/tenant",
            "https://auth.example.com/.well-known/openid-configuration/tenant",
            "https://auth.example.com/tenant/.well-known/openid-configuration",
        ]
    );
    let root = Url::parse("https://auth.example.com").unwrap();
    assert_eq!(server_metadata_candidates(&root).len(), 2);
}

/// What a browser does: one GET, then reads the answer to the end.
async fn browse(addr: std::net::SocketAddr, target: &str) -> String {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let request = format!("GET {target} HTTP/1.1\r\nHost: {addr}\r\n\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.unwrap();
    answer
}

const WAIT: Duration = Duration::from_secs(5);

async fn listen(
    iss_required: bool,
) -> (
    std::net::SocketAddr,
    tokio::task::JoinHandle<Result<String, OauthError>>,
) {
    let listener = CallbackListener::bind().await.unwrap();
    let addr = listener.local_addr();
    // The sign-in goes well once the code is back.
    let wait = tokio::spawn(async move {
        let (code, browser) = listener.wait("st4te", ISSUER, iss_required, WAIT).await?;
        browser.answer(None).await;
        Ok(code)
    });
    (addr, wait)
}

#[tokio::test]
async fn the_code_comes_back_when_state_and_issuer_match() {
    let (addr, wait) = listen(true).await;
    let page = browse(
        addr,
        "/oauth/callback?code=c0de&state=st4te&iss=https%3A%2F%2Fauth.example.com",
    )
    .await;
    assert!(page.starts_with("HTTP/1.1 200"), "{page}");
    assert!(!page.contains("c0de"), "the page reflects nothing");
    assert_eq!(wait.await.unwrap().unwrap(), "c0de");
}

#[tokio::test]
async fn the_browser_waits_for_the_sign_in_to_end_and_hears_why_it_failed() {
    let listener = CallbackListener::bind().await.unwrap();
    let addr = listener.local_addr();
    let page = tokio::spawn(browse(addr, "/oauth/callback?code=c0de&state=st4te"));
    let (code, browser) = listener.wait("st4te", ISSUER, false, WAIT).await.unwrap();
    assert_eq!(code, "c0de");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        !page.is_finished(),
        "the page came before the sign-in ended"
    );
    let failed = OauthError::Token("the server said <no> & \"left\".".into());
    browser.answer(Some(&failed)).await;
    let page = page.await.unwrap();
    assert!(page.starts_with("HTTP/1.1 400"), "{page}");
    assert!(
        page.contains(
            "Sign-in didn't finish: the server said &lt;no&gt; &amp; &quot;left&quot;. \
             Close this tab, go back to Zwiim and choose Sign in again."
        ),
        "{page}"
    );
}

#[tokio::test]
async fn a_browser_left_unanswered_hears_the_sign_in_stopped() {
    let listener = CallbackListener::bind().await.unwrap();
    let addr = listener.local_addr();
    let page = tokio::spawn(browse(addr, "/oauth/callback?code=c0de&state=st4te"));
    let (_, browser) = listener.wait("st4te", ISSUER, false, WAIT).await.unwrap();
    drop(browser);
    let page = page.await.unwrap();
    assert!(
        page.contains("Sign-in didn't finish: the sign-in was stopped in Zwiim."),
        "{page}"
    );
}

#[tokio::test]
async fn a_wrong_state_is_refused() {
    for target in [
        "/oauth/callback?code=c0de&state=other",
        "/oauth/callback?code=c0de",
    ] {
        let (addr, wait) = listen(false).await;
        browse(addr, target).await;
        assert_eq!(wait.await.unwrap(), Err(OauthError::State), "{target}");
    }
}

#[tokio::test]
async fn a_missing_iss_is_refused_when_the_server_advertises_it() {
    let (addr, wait) = listen(true).await;
    browse(addr, "/oauth/callback?code=c0de&state=st4te").await;
    let error = wait.await.unwrap().unwrap_err();
    assert_eq!(error.code(), "oauth_issuer");

    // Without the advertisement, an absent `iss` is fine.
    let (addr, wait) = listen(false).await;
    browse(addr, "/oauth/callback?code=c0de&state=st4te").await;
    assert_eq!(wait.await.unwrap().unwrap(), "c0de");
}

#[tokio::test]
async fn a_wrong_iss_is_refused() {
    let (addr, wait) = listen(false).await;
    browse(
        addr,
        "/oauth/callback?code=c0de&state=st4te&iss=https%3A%2F%2Fevil.example.com",
    )
    .await;
    let error = wait.await.unwrap().unwrap_err();
    assert_eq!(error.code(), "oauth_issuer");
}

#[tokio::test]
async fn an_iss_with_a_trailing_slash_is_the_issuer() {
    let (addr, wait) = listen(true).await;
    browse(
        addr,
        "/oauth/callback?code=c0de&state=st4te&iss=https%3A%2F%2Fauth.example.com%2F",
    )
    .await;
    assert_eq!(wait.await.unwrap().unwrap(), "c0de");
}

#[tokio::test]
async fn a_denied_consent_says_so() {
    let (addr, wait) = listen(false).await;
    browse(addr, "/oauth/callback?error=access_denied&state=st4te").await;
    assert_eq!(wait.await.unwrap(), Err(OauthError::Denied));
}

#[tokio::test]
async fn the_listener_takes_exactly_one_request() {
    let (addr, wait) = listen(false).await;
    // Any other path is a 404 and uses up the one request.
    let page = browse(addr, "/favicon.ico").await;
    assert!(page.starts_with("HTTP/1.1 404"), "{page}");
    assert_eq!(wait.await.unwrap(), Err(OauthError::State));
    assert!(
        TcpStream::connect(addr).await.is_err(),
        "a second connect is refused"
    );

    let (addr, wait) = listen(false).await;
    browse(addr, "/oauth/callback?code=c0de&state=st4te").await;
    assert_eq!(wait.await.unwrap().unwrap(), "c0de");
    assert!(TcpStream::connect(addr).await.is_err());
}

#[tokio::test]
async fn a_spare_connection_that_sends_nothing_doesnt_count() {
    let (addr, wait) = listen(false).await;
    let _spare = TcpStream::connect(addr).await.unwrap();
    browse(addr, "/oauth/callback?code=c0de&state=st4te").await;
    assert_eq!(wait.await.unwrap().unwrap(), "c0de");
}

#[tokio::test]
async fn the_listener_binds_loopback_only() {
    let listener = CallbackListener::bind().await.unwrap();
    let ip = listener.local_addr().ip();
    assert!(
        ip == std::net::Ipv4Addr::LOCALHOST || ip == std::net::Ipv6Addr::LOCALHOST,
        "{ip}"
    );
    let uri = Url::parse(listener.redirect_uri()).unwrap();
    assert_eq!(uri.path(), "/oauth/callback");
    assert_ne!(uri.port(), Some(0));
    assert!(!listener.redirect_uri().contains("localhost"));
    assert!(
        listener.redirect_uri().starts_with("http://127.0.0.1:")
            || listener.redirect_uri().starts_with("http://[::1]:")
    );
}

#[tokio::test]
async fn a_free_preferred_port_is_used_and_a_taken_one_isnt() {
    let first = CallbackListener::bind().await.unwrap();
    let port = first.local_addr().port();
    let second = CallbackListener::bind_preferring(Some(port)).await.unwrap();
    assert_ne!(second.local_addr().port(), port, "taken, so another");
    drop(first);
    let third = CallbackListener::bind_preferring(Some(port)).await.unwrap();
    assert_eq!(third.local_addr().port(), port);
}

#[tokio::test(start_paused = true)]
async fn the_listener_closes_after_its_deadline() {
    let listener = CallbackListener::bind().await.unwrap();
    let addr = listener.local_addr();
    let outcome = listener
        .wait("st4te", ISSUER, false, CALLBACK_DEADLINE)
        .await;
    assert!(matches!(outcome, Err(OauthError::Timeout)));
    assert!(TcpStream::connect(addr).await.is_err());
    assert_eq!(CALLBACK_DEADLINE, Duration::from_secs(600));
}
