//! Connectors that sign in with OAuth, validated against the fake service
//! and authorization server through the stored records, the credential store
//! and egress.

use std::sync::Arc;

use serde_json::{json, Map};

use super::{connector, service, Setup, ALL_STEPS};
use crate::connectors::definition::{from_user, Auth, UserAuth, UserConnector};
use crate::connectors::egress::NetworkClass;
use crate::connectors::fake_mcp::Revocation;
use crate::connectors::oauth;
use crate::connectors::oauth::support::Rig;
use crate::connectors::runtime::ValidateError;
use crate::connectors::store::{
    self, create_connector, save_definition, set_oauth_issuer, ConnectorStatus, CredentialStore,
};
use crate::db::test_helpers::fresh_in_memory_db;
use crate::db::AppDatabase;

/// A connector to the rig's service that signs in with OAuth, with the
/// sign-in done and kept.
pub(in crate::connectors::runtime) async fn signed_in(rig: &Rig) -> Setup {
    let setup = never_signed_in(rig).await;
    let signed = rig.sign_in(&setup.db.conn, &*setup.secrets).await;
    signed
        .keep(&setup.db.conn, &*setup.secrets, &setup.connector)
        .await;
    setup
}

/// The same connector before anyone has signed in.
pub(in crate::connectors::runtime) async fn never_signed_in(rig: &Rig) -> Setup {
    let db = fresh_in_memory_db().await;
    let connector = add_connector(&db, rig, "Work").await;
    let secrets = Arc::new(crate::connectors::credentials::MemorySecrets::default());
    let connectors = service(&db, &secrets);
    Setup::new(db, secrets, connectors, connector)
}

/// Another connector to the rig's service, labelled `label`, in `db`.
async fn add_connector(db: &AppDatabase, rig: &Rig, label: &str) -> String {
    let input = UserConnector {
        name: "Fake".into(),
        url: rig.auth.mcp_url(),
        auth: UserAuth::Bearer,
        network: NetworkClass::Local,
    };
    let mut definition = from_user(input, chrono::Utc::now()).unwrap();
    let mut rest = Map::new();
    rest.insert("oauth".into(), json!({ "discovery": "mcp" }));
    definition.auth = Auth::Oauth { rest };
    save_definition(&db.conn, &definition).await.unwrap();
    create_connector(&db.conn, &definition.id, label, CredentialStore::Keychain)
        .await
        .unwrap()
        .id
}

async fn status(setup: &Setup) -> (ConnectorStatus, Option<String>) {
    let c = store::connector(&setup.db.conn, &setup.connector)
        .await
        .unwrap()
        .unwrap();
    (c.status, c.last_error)
}

#[tokio::test]
async fn a_signed_in_connector_validates_with_its_token_and_becomes_active() {
    let rig = crate::connectors::oauth::support::rig().await;
    let setup = signed_in(&rig).await;
    let changes = setup.connectors.validate(&setup.connector).await.unwrap();
    assert_eq!(changes.added, ["echo"]);
    assert_eq!(status(&setup).await, (ConnectorStatus::Active, None));
    let sent: Vec<_> = rig
        .fake
        .received()
        .into_iter()
        .filter(|r| !r.method.starts_with("HTTP"))
        .collect();
    assert!(!sent.is_empty());
    assert!(sent.iter().all(|r| r
        .header("authorization")
        .is_some_and(|h| h.starts_with("Bearer access-"))));
}

#[tokio::test]
async fn a_connector_nobody_signed_in_to_needs_a_sign_in_and_sends_nothing() {
    let rig = crate::connectors::oauth::support::rig().await;
    let setup = never_signed_in(&rig).await;
    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "needs_reauth");
    assert_eq!(
        status(&setup).await,
        (ConnectorStatus::NeedsReauth, Some("Sign in again".into()))
    );
    assert!(rig.fake.received().is_empty());
}

#[tokio::test]
async fn tokens_for_another_issuer_are_not_used() {
    let rig = crate::connectors::oauth::support::rig().await;
    let setup = signed_in(&rig).await;
    // The connector is now said to be signed in with another server.
    set_oauth_issuer(
        &setup.db.conn,
        &setup.connector,
        Some("https://other.example"),
    )
    .await
    .unwrap();
    let before = rig.fake.received().len();
    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert!(matches!(err, ValidateError::Credential(_)), "{err}");
    assert_eq!(status(&setup).await.0, ConnectorStatus::NeedsReauth);
    assert_eq!(rig.fake.received().len(), before, "nothing was sent");
}

#[tokio::test]
async fn a_refused_refresh_asks_for_a_new_sign_in() {
    let rig = crate::connectors::oauth::support::rig().await;
    // Its token is about to expire, so the call starts with a refresh.
    rig.auth.configure(|s| s.expires_in = 30);
    let setup = signed_in(&rig).await;
    rig.auth.configure(|s| s.fail_next_refresh = true);
    let before = rig.fake.received().len();

    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "needs_reauth", "{err}");
    assert_eq!(
        status(&setup).await,
        (ConnectorStatus::NeedsReauth, Some("Sign in again".into()))
    );
    assert_eq!(rig.fake.received().len(), before, "nothing was sent");

    // Signing in again, and validating, makes it active.
    rig.auth.configure(|s| s.expires_in = 3600);
    let signed = rig.sign_in(&setup.db.conn, &*setup.secrets).await;
    signed
        .keep(&setup.db.conn, &*setup.secrets, &setup.connector)
        .await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    assert_eq!(status(&setup).await, (ConnectorStatus::Active, None));
}

#[tokio::test]
async fn a_token_the_service_keeps_refusing_asks_for_a_new_sign_in() {
    let rig = crate::connectors::oauth::support::rig().await;
    let setup = signed_in(&rig).await;
    rig.auth
        .mcp()
        .require_token("Bearer realm=\"mcp\"", |_| false);
    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert!(matches!(err, ValidateError::KeyRefused), "{err}");
    assert_eq!(
        status(&setup).await,
        (ConnectorStatus::NeedsReauth, Some("Sign in again".into()))
    );
}

#[tokio::test]
async fn a_locked_keychain_changes_nothing_and_keeps_the_tokens() {
    let rig = crate::connectors::oauth::support::rig().await;
    let setup = signed_in(&rig).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    let tokens = setup.secrets.names();
    setup
        .secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let err = setup
        .connectors
        .validate(&setup.connector)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "credential_store_unavailable");
    assert_eq!(status(&setup).await, (ConnectorStatus::Active, None));
    setup
        .secrets
        .broken
        .store(false, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(setup.secrets.names(), tokens);
    setup.connectors.validate(&setup.connector).await.unwrap();
}

#[tokio::test]
async fn revoking_tells_the_service_and_deletes_the_tokens() {
    let rig = crate::connectors::oauth::support::rig().await;
    rig.auth.configure(|s| s.revocation = Revocation::On);
    let setup = signed_in(&rig).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    assert!(!setup.secrets.names().is_empty());

    setup.connectors.revoke(&setup.connector).await.unwrap();
    let asked = rig.auth.revocations();
    assert_eq!(asked.len(), 1, "the service was asked once");
    // The refresh token is what goes, by RFC 7009's form, as a public client.
    assert!(
        asked[0].form["token"].starts_with("refresh-"),
        "{:?}",
        asked[0].form
    );
    assert_eq!(asked[0].form["token_type_hint"], "refresh_token");
    assert!(asked[0].form.contains_key("client_id"));
    assert_eq!(asked[0].authorization, None);
    let revoked = connector(&setup).await;
    assert_eq!(revoked.status, ConnectorStatus::Revoked);
    assert_eq!(revoked.revocation, ALL_STEPS);
    assert!(setup.secrets.names().is_empty(), "the tokens are gone");
}

#[tokio::test]
async fn a_service_without_revocation_still_revokes() {
    let rig = crate::connectors::oauth::support::rig().await;
    let setup = signed_in(&rig).await;
    setup.connectors.validate(&setup.connector).await.unwrap();

    setup.connectors.revoke(&setup.connector).await.unwrap();
    assert!(rig.auth.revocations().is_empty());
    assert_eq!(connector(&setup).await.status, ConnectorStatus::Revoked);
    assert!(setup.secrets.names().is_empty());
}

#[tokio::test]
async fn an_unreachable_revocation_endpoint_doesnt_block_revoking() {
    let rig = crate::connectors::oauth::support::rig().await;
    rig.auth
        .configure(|s| s.revocation = Revocation::Unreachable);
    let setup = signed_in(&rig).await;
    setup.connectors.validate(&setup.connector).await.unwrap();

    setup.connectors.revoke(&setup.connector).await.unwrap();
    let revoked = connector(&setup).await;
    assert_eq!(revoked.status, ConnectorStatus::Revoked);
    assert_eq!(revoked.revocation, ALL_STEPS);
    assert!(setup.secrets.names().is_empty());
}

#[tokio::test]
async fn a_locked_keychain_waits_before_the_service_is_told() {
    let rig = crate::connectors::oauth::support::rig().await;
    rig.auth.configure(|s| s.revocation = Revocation::On);
    let setup = signed_in(&rig).await;
    setup.connectors.validate(&setup.connector).await.unwrap();
    let broken = &setup.secrets.broken;

    broken.store(true, std::sync::atomic::Ordering::SeqCst);
    let err = setup.connectors.revoke(&setup.connector).await.unwrap_err();
    assert_eq!(err.code(), "credential_store_unavailable");
    assert_eq!(connector(&setup).await.status, ConnectorStatus::Revoking);
    assert!(
        rig.auth.revocations().is_empty(),
        "the tokens couldn't be read"
    );

    broken.store(false, std::sync::atomic::Ordering::SeqCst);
    setup.connectors.revoke(&setup.connector).await.unwrap();
    assert_eq!(rig.auth.revocations().len(), 1);
    assert_eq!(connector(&setup).await.status, ConnectorStatus::Revoked);
    assert!(setup.secrets.names().is_empty());
}

/// A second connector on the rig's issuer, signed in after its client was
/// registered anew: the issuer's client is no longer the first one's.
async fn two_signed_in_with_different_clients(rig: &Rig) -> (Setup, String) {
    let first = signed_in(rig).await;
    // The sign-in port is no longer the one the client was registered for.
    oauth::save_registration(
        &first.db.conn,
        &oauth::Registration {
            issuer: rig.auth.issuer(),
            client_id: "someone-else".into(),
            kind: oauth::RegistrationKind::Dcr,
            redirect_uri: "http://127.0.0.1:1/oauth/callback".into(),
            secret_ref: None,
            auth_method: None,
        },
    )
    .await
    .unwrap();
    let second = add_connector(&first.db, rig, "Home").await;
    let signed = rig.sign_in(&first.db.conn, &*first.secrets).await;
    signed.keep(&first.db.conn, &*first.secrets, &second).await;
    let current = oauth::registration(&first.db.conn, &rig.auth.issuer())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(current.client_id, signed.client.client_id);
    (first, second)
}

fn refresh_clients(rig: &Rig) -> Vec<String> {
    rig.auth
        .token_requests()
        .into_iter()
        .filter(|r| r.form["grant_type"] == "refresh_token")
        .map(|r| r.form["client_id"].clone())
        .collect()
}

#[tokio::test]
async fn a_sign_in_that_registers_anew_doesnt_change_how_another_connector_refreshes() {
    let rig = crate::connectors::oauth::support::rig().await;
    rig.auth.configure(|s| s.expires_in = 30);
    let (first, _second) = two_signed_in_with_different_clients(&rig).await;
    let made_as = oauth::load_tokens(&*first.secrets, &first.connector, &rig.auth.issuer())
        .unwrap()
        .client_id
        .unwrap();

    // Every token expires within a minute, so validating refreshes.
    first.connectors.validate(&first.connector).await.unwrap();
    let refreshed = refresh_clients(&rig);
    assert!(!refreshed.is_empty());
    assert!(refreshed.iter().all(|c| *c == made_as), "{refreshed:?}");
    assert_eq!(status(&first).await, (ConnectorStatus::Active, None));
}

#[tokio::test]
async fn revoking_asks_as_the_client_the_connector_signed_in_with() {
    let rig = crate::connectors::oauth::support::rig().await;
    rig.auth.configure(|s| s.revocation = Revocation::On);
    let (first, _second) = two_signed_in_with_different_clients(&rig).await;
    let made_as = oauth::load_tokens(&*first.secrets, &first.connector, &rig.auth.issuer())
        .unwrap()
        .client_id
        .unwrap();

    first.connectors.revoke(&first.connector).await.unwrap();
    let asked = rig.auth.revocations();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].form["client_id"], made_as);
}

#[tokio::test]
async fn a_manual_clients_secret_survives_another_clients_sign_in() {
    let rig = crate::connectors::oauth::support::rig().await;
    rig.auth.configure(|s| s.dcr = false);
    let first = never_signed_in(&rig).await;
    let metadata = rig.discovered().await.metadata;
    let egress = rig.egress(&rig.discovered().await);
    let enter = |id: &str, secret: &str| {
        Some(oauth::ManualClient {
            client_id: id.into(),
            client_secret: Some(secret.into()),
        })
    };
    let one = oauth::choose_client(
        &first.db.conn,
        &*first.secrets,
        &egress,
        &metadata,
        "http://127.0.0.1:1/oauth/callback",
        enter("one", "secret-one"),
    )
    .await
    .unwrap();
    // A connector signed in as `one`; then another connector enters `two`.
    let stored = oauth::Stored {
        issuer: rig.auth.issuer(),
        token_endpoint: format!("{}/token", rig.auth.issuer()),
        revocation_endpoint: None,
        resource: rig.auth.mcp_url(),
        client_id: Some(one.client_id.clone()),
        client_secret_ref: one.secret_ref.clone(),
        client_auth: Some(one.auth),
        tokens: oauth::Tokens {
            access_token: "a".into(),
            refresh_token: Some("r".into()),
            expires_at: None,
            scope: None,
        },
    };
    oauth::choose_client(
        &first.db.conn,
        &*first.secrets,
        &egress,
        &metadata,
        "http://127.0.0.1:1/oauth/callback",
        enter("two", "secret-two"),
    )
    .await
    .unwrap();
    let again = oauth::signed_in_client(&first.db.conn, &*first.secrets, &stored)
        .await
        .unwrap();
    assert_eq!(
        (again.client_id.as_str(), again.secret.as_deref()),
        ("one", Some("secret-one"))
    );
}
