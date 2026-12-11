//! Choosing a client against the fake authorization server, with the
//! database and keychain stand-ins.

use super::super::callback::CALLBACK_PATH;
use super::super::registration::{forget_client_registration, forget_registration};
use super::super::support::{rig, Rig};
use super::*;
use crate::connectors::credentials::MemorySecrets;
use crate::db::test_helpers::fresh_in_memory_db;

const REDIRECT: &str = "http://127.0.0.1:41000/oauth/callback";
const CIMD: &str = "https://zwiim.test/oauth/client-metadata.json";

struct Choosing {
    rig: Rig,
    db: crate::db::AppDatabase,
    secrets: MemorySecrets,
    metadata: ServerMetadata,
    egress: EgressHttpClient,
}

async fn choosing() -> Choosing {
    let rig = rig().await;
    let found = rig.discovered().await;
    Choosing {
        egress: rig.egress(&found),
        metadata: found.metadata,
        db: fresh_in_memory_db().await,
        secrets: MemorySecrets::default(),
        rig,
    }
}

impl Choosing {
    async fn choose(
        &self,
        redirect_uri: &str,
        manual: Option<ManualClient>,
    ) -> Result<Client, OauthError> {
        choose_client(
            &self.db.conn,
            &self.secrets,
            &self.egress,
            &self.metadata,
            redirect_uri,
            manual,
        )
        .await
    }

    async fn choose_with(
        &self,
        pre_registered: &[(&str, &str)],
        cimd: Option<&str>,
    ) -> Result<Client, OauthError> {
        choose(
            &self.db.conn,
            &self.secrets,
            &self.egress,
            &self.metadata,
            REDIRECT,
            None,
            pre_registered,
            cimd,
        )
        .await
    }
}

fn manual(secret: Option<&str>) -> Option<ManualClient> {
    Some(ManualClient {
        client_id: "typed-id".into(),
        client_secret: secret.map(str::to_string),
    })
}

#[tokio::test]
async fn a_pre_registered_client_wins() {
    let c = choosing().await;
    c.rig.auth.configure(|s| s.cimd = true);
    let issuer = c.metadata.issuer.clone();
    let client = c
        .choose_with(&[(issuer.as_str(), "catalog-id")], Some(CIMD))
        .await
        .unwrap();
    assert_eq!(
        (client.client_id.as_str(), client.kind),
        ("catalog-id", RegistrationKind::PreRegistered)
    );
    assert!(
        c.rig.auth.registrations().is_empty(),
        "nothing was registered"
    );
    let stored = registration(&c.db.conn, &issuer).await.unwrap().unwrap();
    assert_eq!(stored.client_id, "catalog-id");
}

#[tokio::test]
async fn cimd_is_used_when_offered_and_live() {
    let mut c = choosing().await;
    c.metadata.client_id_metadata_document_supported = Some(true);
    let client = c.choose_with(&[], Some(CIMD)).await.unwrap();
    assert_eq!(
        (client.client_id.as_str(), client.kind),
        (CIMD, RegistrationKind::Cimd)
    );
    assert!(c.rig.auth.registrations().is_empty());

    // Offered, but a server that doesn't take documents gets none.
    let mut c = choosing().await;
    c.metadata.client_id_metadata_document_supported = Some(false);
    let client = c.choose_with(&[], Some(CIMD)).await.unwrap();
    assert_eq!(client.kind, RegistrationKind::Dcr);
}

#[tokio::test]
async fn a_server_that_takes_documents_gets_zwiims_hosted_one() {
    let c = choosing().await;
    c.rig.auth.configure(|s| s.cimd = true);
    // The metadata is read again, now saying it takes documents.
    let mut metadata = c.metadata.clone();
    metadata.client_id_metadata_document_supported = Some(true);
    let client = choose_client(&c.db.conn, &c.secrets, &c.egress, &metadata, REDIRECT, None)
        .await
        .unwrap();
    assert_eq!(
        (Some(client.client_id.as_str()), client.kind),
        (CIMD_CLIENT_ID, RegistrationKind::Cimd)
    );
    assert!(c.rig.auth.registrations().is_empty());
}

#[test]
fn the_shipped_client_id_is_the_documents_own_address() {
    let document: serde_json::Value =
        serde_json::from_str(include_str!("../client-metadata.json")).unwrap();
    assert_eq!(document["client_id"].as_str(), CIMD_CLIENT_ID);
    assert_eq!(document["token_endpoint_auth_method"], "none");
    // Port-less loopback redirects (RFC 8252 §7.3) on the listener's own
    // addresses and path; never `localhost`.
    let redirects: Vec<&str> = document["redirect_uris"]
        .as_array()
        .unwrap()
        .iter()
        .map(|uri| uri.as_str().unwrap())
        .collect();
    assert_eq!(
        redirects,
        [
            format!("http://127.0.0.1{CALLBACK_PATH}"),
            format!("http://[::1]{CALLBACK_PATH}"),
        ]
    );
}

#[tokio::test]
async fn dcr_registers_a_public_client_with_the_exact_redirect() {
    let c = choosing().await;
    let client = c.choose(REDIRECT, None).await.unwrap();
    assert_eq!(client.kind, RegistrationKind::Dcr);
    assert!(client.secret.is_none());
    let sent = c.rig.auth.registrations();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["redirect_uris"], serde_json::json!([REDIRECT]));
    assert_eq!(sent[0]["token_endpoint_auth_method"], "none");
    assert_eq!(sent[0]["client_name"], "Zwiim");
    assert_eq!(sent[0]["response_types"], serde_json::json!(["code"]));
    assert_eq!(
        sent[0]["grant_types"],
        serde_json::json!(["authorization_code", "refresh_token"])
    );
    let stored = registration(&c.db.conn, &c.metadata.issuer)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.client_id, client.client_id);
    assert_eq!(stored.redirect_uri, REDIRECT);
}

#[tokio::test]
async fn a_secret_dcr_issues_goes_to_the_keychain_and_is_used() {
    let c = choosing().await;
    c.rig.auth.configure(|s| s.dcr_secret = true);
    let client = c.choose(REDIRECT, None).await.unwrap();
    assert_eq!(client.kind, RegistrationKind::Dcr);
    let secret = client.secret.clone().expect("the issued secret");
    let name = secret_name(&c.metadata.issuer, &client.client_id);
    assert_eq!(c.secrets.get(&name).unwrap(), Some(secret.clone()));
    let stored = registration(&c.db.conn, &c.metadata.issuer)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.secret_ref.as_deref(), Some(name.as_str()));
    assert!(!format!("{stored:?}").contains(&secret));
    // Used again, secret and all.
    let again = c.choose(REDIRECT, None).await.unwrap();
    assert_eq!(again.secret, Some(secret));
    assert_eq!(c.rig.auth.registrations().len(), 1);
}

#[tokio::test]
async fn a_locked_keychain_stops_a_dcr_client_with_a_secret() {
    let c = choosing().await;
    c.rig.auth.configure(|s| s.dcr_secret = true);
    c.secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let error = c.choose(REDIRECT, None).await.unwrap_err();
    assert_eq!(error.code(), "credential_store_unavailable");
    assert!(registration(&c.db.conn, &c.metadata.issuer)
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn a_dcr_client_used_again_proves_itself_as_it_was_registered() {
    let mut c = choosing().await;
    c.rig.auth.configure(|s| {
        s.dcr_secret = true;
        s.dcr_auth = Some("client_secret_post");
    });
    c.metadata.token_endpoint_auth_methods_supported =
        vec!["client_secret_basic".into(), "client_secret_post".into()];
    let first = c.choose(REDIRECT, None).await.unwrap();
    assert_eq!(first.auth, ClientAuth::Post);
    let again = c.choose(REDIRECT, None).await.unwrap();
    assert_eq!(again.client_id, first.client_id);
    assert_eq!(again.auth, ClientAuth::Post);
}

#[tokio::test]
async fn a_stored_dcr_client_is_reused() {
    let c = choosing().await;
    let first = c.choose(REDIRECT, None).await.unwrap();
    let again = c.choose(REDIRECT, None).await.unwrap();
    assert_eq!(first.client_id, again.client_id);
    assert_eq!(c.rig.auth.registrations().len(), 1);
}

#[tokio::test]
async fn a_taken_port_registers_again() {
    let c = choosing().await;
    let first = c.choose(REDIRECT, None).await.unwrap();
    let other = "http://127.0.0.1:41001/oauth/callback";
    let second = c.choose(other, None).await.unwrap();
    assert_ne!(first.client_id, second.client_id);
    assert_eq!(c.rig.auth.registrations().len(), 2);
    assert_eq!(
        c.rig.auth.registrations()[1]["redirect_uris"],
        serde_json::json!([other])
    );
    // The row was replaced, so the new redirect is the one remembered.
    let stored = registration(&c.db.conn, &c.metadata.issuer)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (stored.client_id, stored.redirect_uri),
        (second.client_id, other.to_string())
    );
}

#[tokio::test]
async fn no_cimd_no_dcr_asks_for_a_client() {
    let mut c = choosing().await;
    c.metadata.registration_endpoint = None;
    let error = c.choose(REDIRECT, None).await.unwrap_err();
    assert_eq!(error, OauthError::ClientNeeded);
    assert_eq!(error.code(), "oauth_client_needed");
    // A server that has the endpoint but refuses to register is the same.
    let mut c = choosing().await;
    c.rig.auth.configure(|s| s.dcr = false);
    c.metadata.registration_endpoint = Some(format!("{}/register", c.rig.auth.issuer()));
    assert_eq!(
        c.choose(REDIRECT, None).await.unwrap_err(),
        OauthError::ClientNeeded
    );
}

#[tokio::test]
async fn a_manual_secret_goes_to_the_keychain_not_the_db() {
    let mut c = choosing().await;
    c.metadata.registration_endpoint = None;
    let client = c.choose(REDIRECT, manual(Some("s3cret"))).await.unwrap();
    assert_eq!(
        (client.client_id.as_str(), client.kind),
        ("typed-id", RegistrationKind::Manual)
    );
    assert_eq!(client.secret.as_deref(), Some("s3cret"));

    let name = secret_name(&c.metadata.issuer, "typed-id");
    assert_eq!(c.secrets.names(), std::slice::from_ref(&name));
    assert_eq!(c.secrets.get(&name).unwrap().as_deref(), Some("s3cret"));
    let stored = registration(&c.db.conn, &c.metadata.issuer)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.secret_ref.as_deref(), Some(name.as_str()));
    let row = format!("{stored:?}");
    assert!(!row.contains("s3cret"), "{row}");
    assert!(!format!("{client:?}").contains("s3cret"));

    // Used again with no input, secret and all.
    let again = c.choose(REDIRECT, None).await.unwrap();
    assert_eq!(again.secret.as_deref(), Some("s3cret"));
    // Another client replaces it but leaves its secret to whoever signed in with it.
    let fixed = c
        .choose(
            REDIRECT,
            Some(ManualClient {
                client_id: "fixed".into(),
                client_secret: None,
            }),
        )
        .await
        .unwrap();
    assert_eq!(fixed.client_id, "fixed");
    assert_eq!(c.secrets.names(), std::slice::from_ref(&name));
    // The same client again, now with no secret, forgets the one it had.
    c.choose(REDIRECT, manual(None)).await.unwrap();
    assert!(c.secrets.names().is_empty());
}

#[tokio::test]
async fn a_locked_keychain_stops_a_manual_client() {
    let mut c = choosing().await;
    c.metadata.registration_endpoint = None;
    c.secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let error = c
        .choose(REDIRECT, manual(Some("s3cret")))
        .await
        .unwrap_err();
    assert_eq!(error.code(), "credential_store_unavailable");
    assert!(registration(&c.db.conn, &c.metadata.issuer)
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn a_registration_is_replaced_and_forgotten_per_issuer() {
    let db = fresh_in_memory_db().await;
    let made = |issuer: &str, client_id: &str| Registration {
        issuer: issuer.into(),
        client_id: client_id.into(),
        kind: RegistrationKind::Dcr,
        redirect_uri: REDIRECT.into(),
        secret_ref: None,
        auth_method: None,
    };
    save_registration(&db.conn, &made("https://a.example", "one"))
        .await
        .unwrap();
    save_registration(&db.conn, &made("https://b.example", "other"))
        .await
        .unwrap();
    save_registration(&db.conn, &made("https://a.example", "two"))
        .await
        .unwrap();
    let a = registration(&db.conn, "https://a.example")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(a, made("https://a.example", "two"));

    forget_registration(&db.conn, "https://a.example")
        .await
        .unwrap();
    forget_registration(&db.conn, "https://a.example")
        .await
        .unwrap();
    assert!(registration(&db.conn, "https://a.example")
        .await
        .unwrap()
        .is_none());
    assert!(registration(&db.conn, "https://b.example")
        .await
        .unwrap()
        .is_some());
}

#[test]
fn the_client_proves_itself_as_the_mcp_sdk_would() {
    use ClientAuth::{Basic, None as Public, Post};
    let listed = |methods: &[&str]| methods.iter().map(|m| m.to_string()).collect::<Vec<_>>();
    let cases: &[(bool, &[&str], Option<&str>, ClientAuth)] = &[
        // Nothing listed: Basic for a secret (RFC 8414 §2's default).
        (true, &[], None, Basic),
        (false, &[], None, Public),
        (
            true,
            &["client_secret_basic", "client_secret_post"],
            None,
            Basic,
        ),
        (true, &["client_secret_post"], None, Post),
        (true, &["none", "client_secret_post"], None, Post),
        (false, &["client_secret_basic", "none"], None, Public),
        (true, &["none"], None, Public),
        // Nothing that fits: the secret goes in the body.
        (true, &["private_key_jwt"], None, Post),
        (false, &["private_key_jwt"], None, Public),
        // What the registration said, when the server lists it or lists nothing.
        (
            true,
            &["client_secret_basic", "client_secret_post"],
            Some("client_secret_post"),
            Post,
        ),
        (true, &[], Some("client_secret_post"), Post),
        (
            true,
            &["client_secret_basic"],
            Some("client_secret_post"),
            Basic,
        ),
        // A method that needs a secret the client doesn't have isn't used.
        (false, &[], Some("client_secret_basic"), Public),
        (true, &[], Some("private_key_jwt"), Basic),
    ];
    for (has_secret, methods, registered, expected) in cases {
        assert_eq!(
            ClientAuth::pick(*has_secret, &listed(methods), *registered),
            *expected,
            "has a secret: {has_secret}, listed {methods:?}, registered {registered:?}"
        );
    }
}

#[tokio::test]
async fn a_refused_client_is_forgotten_only_while_it_is_the_issuers() {
    let c = choosing().await;
    let first = c.choose(REDIRECT, None).await.unwrap();
    let issuer = &c.metadata.issuer;
    // Another sign-in registered meanwhile: its client stays.
    let other = c
        .choose("http://127.0.0.1:41002/oauth/callback", None)
        .await
        .unwrap();
    forget_client_registration(&c.db.conn, issuer, &first.client_id)
        .await
        .unwrap();
    let kept = registration(&c.db.conn, issuer).await.unwrap().unwrap();
    assert_eq!(kept.client_id, other.client_id);
    forget_client_registration(&c.db.conn, issuer, &other.client_id)
        .await
        .unwrap();
    assert!(registration(&c.db.conn, issuer).await.unwrap().is_none());
}
