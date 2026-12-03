//! The credential an OAuth connector sends, against the fake authorization
//! server and, for the retry on a 401, a real upstream.

use std::sync::atomic::Ordering;

use http::header::AUTHORIZATION;

use super::super::support::{rig, Rig, SignedIn};
use super::super::tokens::load_tokens;
use super::*;
use crate::connectors::credentials::{MemorySecrets, StaticSource};
use crate::connectors::egress::{EgressGuard, EndpointRule};
use crate::connectors::fake_mcp::{Era, FakeMcp};
use crate::connectors::mcp::McpUpstream;
use crate::connectors::upstream::Upstream;
use crate::db::test_helpers::fresh_in_memory_db;

const ID: &str = "c1";

/// A signed-in connector `ID`, its tokens kept, and a source for it.
async fn signed_in(rig: &Rig) -> (SignedIn, Arc<MemorySecrets>, Arc<OauthSource>) {
    let db = fresh_in_memory_db().await;
    let secrets = Arc::new(MemorySecrets::default());
    let signed = rig.sign_in(&db.conn, &*secrets).await;
    save_tokens(&*secrets, ID, &signed.stored).unwrap();
    let source = open(rig, &signed, &secrets, Arc::default()).await.unwrap();
    (signed, secrets, source)
}

async fn open(
    rig: &Rig,
    signed: &SignedIn,
    secrets: &Arc<MemorySecrets>,
    cell: Arc<TokenCell>,
) -> Result<Arc<OauthSource>, CredentialError> {
    OauthSource::open(
        cell,
        secrets.clone(),
        ID,
        &signed.stored.issuer,
        Arc::new(rig.egress(&signed.found)),
        signed.client.clone(),
    )
    .await
}

fn refreshes(rig: &Rig) -> usize {
    rig.auth
        .token_requests()
        .iter()
        .filter(|r| r.form["grant_type"] == "refresh_token")
        .count()
}

fn bearer(credential: &Option<Credential>) -> String {
    let (_, value) = credential.as_ref().unwrap().parts();
    value
        .to_str()
        .unwrap()
        .strip_prefix("Bearer ")
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn a_token_with_time_left_is_sent_as_it_is() {
    let rig = rig().await;
    let (signed, _, source) = signed_in(&rig).await;
    let credential = source.current().await.unwrap();
    assert_eq!(bearer(&credential), signed.stored.tokens.access_token);
    assert_eq!(refreshes(&rig), 0);
    let (name, _) = credential.as_ref().unwrap().parts();
    assert_eq!(name, AUTHORIZATION);
    assert!(source.is_keyed());
}

#[tokio::test]
async fn an_expiring_token_is_refreshed_before_the_call() {
    let rig = rig().await;
    // The first token has half a minute left.
    rig.auth.configure(|s| s.expires_in = 30);
    let (signed, secrets, source) = signed_in(&rig).await;
    rig.auth.configure(|s| s.expires_in = 3600);

    let credential = source.current().await.unwrap();
    assert_eq!(refreshes(&rig), 1);
    assert_ne!(bearer(&credential), signed.stored.tokens.access_token);
    // The new tokens are kept, and the next call needs no refresh.
    let kept = load_tokens(&*secrets, ID, &signed.stored.issuer).unwrap();
    assert_eq!(kept.tokens.access_token, bearer(&credential));
    source.current().await.unwrap();
    assert_eq!(refreshes(&rig), 1);
}

#[tokio::test]
async fn a_rotated_refresh_token_is_kept_for_the_next_refresh() {
    let rig = rig().await;
    rig.auth.configure(|s| s.expires_in = 30);
    let (signed, secrets, source) = signed_in(&rig).await;
    // Every refresh rotates and issues a token about to expire again.
    source.current().await.unwrap();
    source.current().await.unwrap();
    assert_eq!(refreshes(&rig), 2, "the second used the rotated token");
    let kept = load_tokens(&*secrets, ID, &signed.stored.issuer).unwrap();
    assert_ne!(
        kept.tokens.refresh_token,
        signed.stored.tokens.refresh_token
    );
}

#[tokio::test]
async fn a_refused_refresh_asks_for_a_new_sign_in_and_nothing_goes_out() {
    let rig = rig().await;
    rig.auth.configure(|s| s.expires_in = 30);
    let (_, _, source) = signed_in(&rig).await;
    let before = rig.fake.received().len();
    rig.auth.configure(|s| s.fail_next_refresh = true);
    assert_eq!(
        source.current().await.unwrap_err(),
        CredentialError::NeedsReauth
    );
    // And again, without asking the server a second time.
    assert_eq!(
        source.current().await.unwrap_err(),
        CredentialError::NeedsReauth
    );
    assert_eq!(refreshes(&rig), 1);
    assert_eq!(rig.fake.received().len(), before, "nothing was sent");
}

#[tokio::test]
async fn a_refresh_that_cant_be_asked_keeps_the_tokens() {
    let rig = rig().await;
    rig.auth.configure(|s| s.expires_in = 30);
    let (signed, secrets, _) = signed_in(&rig).await;
    // The token endpoint is not one of this connector's origins.
    let nowhere = EgressHttpClient::new(Arc::new(EgressGuard::new(
        vec![],
        Arc::new(crate::connectors::egress::SystemResolver),
    )))
    .unwrap();
    let source = OauthSource::open(
        Arc::default(),
        secrets.clone(),
        ID,
        &signed.stored.issuer,
        Arc::new(nowhere),
        signed.client.clone(),
    )
    .await
    .unwrap();
    let error = source.current().await.unwrap_err();
    assert_eq!(error.code(), "credential_refresh_failed");
    assert!(load_tokens(&*secrets, ID, &signed.stored.issuer).is_ok());
    // Still not signed out: the next call asks again.
    assert_eq!(source.current().await.unwrap_err(), error);
}

#[tokio::test]
async fn concurrent_calls_share_one_refresh() {
    let rig = rig().await;
    rig.auth.configure(|s| s.expires_in = 30);
    let (_, _, source) = signed_in(&rig).await;
    rig.auth.configure(|s| s.expires_in = 3600);

    let calls: Vec<_> = (0..8)
        .map(|_| {
            let source = source.clone();
            tokio::spawn(async move { source.current().await.unwrap() })
        })
        .collect();
    let mut tokens = Vec::new();
    for call in calls {
        tokens.push(bearer(&call.await.unwrap()));
    }
    assert_eq!(refreshes(&rig), 1);
    assert!(tokens.windows(2).all(|pair| pair[0] == pair[1]));
}

#[tokio::test]
async fn tokens_for_another_issuer_are_not_used() {
    let rig = rig().await;
    let (signed, secrets, _) = signed_in(&rig).await;
    let error = OauthSource::open(
        Arc::default(),
        secrets.clone(),
        ID,
        "https://another.example",
        Arc::new(rig.egress(&signed.found)),
        signed.client.clone(),
    )
    .await
    .err()
    .unwrap();
    assert_eq!(error, CredentialError::NeedsReauth);
    // Nothing kept for a connector at all is the same.
    let error = OauthSource::open(
        Arc::default(),
        secrets,
        "c2",
        &signed.stored.issuer,
        Arc::new(rig.egress(&signed.found)),
        signed.client.clone(),
    )
    .await
    .err()
    .unwrap();
    assert_eq!(error, CredentialError::NeedsReauth);
}

#[tokio::test]
async fn two_connectors_on_one_issuer_keep_their_own_tokens() {
    let rig = rig().await;
    rig.auth.configure(|s| s.expires_in = 30);
    let db = fresh_in_memory_db().await;
    let secrets = Arc::new(MemorySecrets::default());
    // Two sign-ins with the same server: one registered client, two grants.
    let first = rig.sign_in(&db.conn, &*secrets).await;
    let second = rig.sign_in(&db.conn, &*secrets).await;
    assert_eq!(first.client.client_id, second.client.client_id);
    assert_ne!(
        first.stored.tokens.access_token,
        second.stored.tokens.access_token
    );
    save_tokens(&*secrets, "work", &first.stored).unwrap();
    save_tokens(&*secrets, "home", &second.stored).unwrap();

    rig.auth.configure(|s| s.expires_in = 3600);
    let work = open_as("work", &rig, &first, &secrets).await;
    let home = open_as("home", &rig, &second, &secrets).await;
    // Refreshing one leaves the other's tokens as they were.
    let refreshed = bearer(&work.current().await.unwrap());
    assert_ne!(refreshed, first.stored.tokens.access_token);
    let kept = load_tokens(&*secrets, "home", &second.stored.issuer).unwrap();
    assert_eq!(kept.tokens.access_token, second.stored.tokens.access_token);
    let home_token = bearer(&home.current().await.unwrap());
    assert_ne!(home_token, refreshed);
    assert_eq!(refreshes(&rig), 2);
}

async fn open_as(
    id: &str,
    rig: &Rig,
    signed: &SignedIn,
    secrets: &Arc<MemorySecrets>,
) -> Arc<OauthSource> {
    OauthSource::open(
        Arc::default(),
        secrets.clone(),
        id,
        &signed.stored.issuer,
        Arc::new(rig.egress(&signed.found)),
        signed.client.clone(),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_locked_keychain_stops_a_refresh_but_the_new_tokens_are_not_lost() {
    let rig = rig().await;
    rig.auth.configure(|s| s.expires_in = 30);
    let (signed, secrets, source) = signed_in(&rig).await;
    rig.auth.configure(|s| s.expires_in = 3600);

    secrets.broken.store(true, Ordering::SeqCst);
    let error = source.current().await.unwrap_err();
    assert_eq!(error.code(), "credential_store_unavailable");
    // The refresh went through, so the old refresh token is spent.
    assert_eq!(refreshes(&rig), 1);

    secrets.broken.store(false, Ordering::SeqCst);
    let credential = source.current().await.unwrap();
    assert_eq!(refreshes(&rig), 1, "no second refresh");
    let kept = load_tokens(&*secrets, ID, &signed.stored.issuer).unwrap();
    assert_eq!(kept.tokens.access_token, bearer(&credential));
}

/// A fake service whose MCP endpoint wants the token, and an upstream on it.
async fn upstream(rig: &Rig, source: Arc<OauthSource>, signed: &SignedIn) -> McpUpstream {
    let url = rig.mcp_url();
    McpUpstream::connect_http(&url, Arc::new(rig.egress(&signed.found)), source)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_401_refreshes_once_and_retries() {
    let rig = rig().await;
    let (signed, _, source) = signed_in(&rig).await;
    let upstream = upstream(&rig, source, &signed).await;
    assert_eq!(upstream.list_tools().await.unwrap().tools.len(), 1);
    assert_eq!(refreshes(&rig), 0);

    // The service forgets the token: the request is refused, a new token is
    // fetched once, and the same request goes out again.
    rig.auth.expire_access_tokens();
    let before = rig
        .fake
        .received_methods()
        .iter()
        .filter(|m| *m == "HTTP 401")
        .count();
    assert_eq!(upstream.list_tools().await.unwrap().tools.len(), 1);
    // Refreshed once, however many requests were refused meanwhile.
    assert_eq!(refreshes(&rig), 1);
    let after = rig
        .fake
        .received_methods()
        .iter()
        .filter(|m| *m == "HTTP 401")
        .count();
    assert!(after > before);
}

#[tokio::test]
async fn a_401_that_a_new_token_doesnt_fix_is_a_refused_key() {
    let rig = rig().await;
    let (signed, _, source) = signed_in(&rig).await;
    let upstream = upstream(&rig, source, &signed).await;
    // Whatever token comes, the service refuses it.
    rig.auth
        .mcp()
        .require_token("Bearer realm=\"x\"", |_| false);
    let error = upstream.list_tools().await.unwrap_err();
    assert_eq!(
        error,
        crate::connectors::upstream::ConnectorError::KeyRefused
    );
    assert_eq!(refreshes(&rig), 1, "one refresh, not a loop");
}

#[tokio::test]
async fn a_static_key_is_refused_without_a_refresh() {
    let fake = FakeMcp::new(Era::Modern);
    let server = fake.serve_http().await;
    server.refuse_with(Some(http::StatusCode::UNAUTHORIZED));
    let egress = Arc::new(
        EgressHttpClient::new(Arc::new(EgressGuard::new(
            vec![EndpointRule::new(
                &format!("http://{}", server.addr()),
                true,
                crate::connectors::egress::NetworkClass::Local,
            )
            .unwrap()],
            Arc::new(crate::connectors::egress::SystemResolver),
        )))
        .unwrap(),
    );
    let key = Credential::new(AUTHORIZATION, "Bearer k").unwrap();
    let source = StaticSource::shared(Some(key.clone()));
    assert_eq!(source.current().await.unwrap().as_ref(), Some(&key));
    assert!(!source.refused(&key).await.unwrap());
    assert!(!StaticSource::shared(None).is_keyed());
    let url = url::Url::parse(&server.url()).unwrap();
    let error = McpUpstream::connect_http(&url, egress, source)
        .await
        .err()
        .unwrap();
    assert_eq!(
        error,
        crate::connectors::upstream::ConnectorError::KeyRefused
    );
    assert_eq!(fake.received().len(), 0);
}
